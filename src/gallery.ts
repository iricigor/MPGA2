import "@fontsource-variable/manrope";
import "@fontsource-variable/playfair-display";
import "./gallery.css";
import "./sidebar.css";
import "./faces.css";
import "./photo-editor.css";
import "./overview.css";
import "./look.css";
import "./albums.css";
import { noFilter, seesAccess } from "./access";
import { accessView } from "./access-view";
import type { AccessViewState } from "./access-view";
import { activityMark, activityView } from "./activity-view";
import { addressOf, albumAliasAt, copyInvitation, copyLink, demoIsTemporary, favoritesAddress, isDemoPlace, placeAt } from "./addresses";
import { createAlbumDownload } from "./album-download";
import { createAlbumImprint } from "./album-imprint";
import { albumDateLabel, createAlbumsView, loadingAlbums } from "./albums-view";
import { createBulkActions } from "./bulk-dialogs";
import { createCalendarPage } from "./calendar-view";
import { coverAdjustment } from "./cover-adjustment";
import { coverMedia, frameCover } from "./cover-framing";
import { dateDialog } from "./date-dialog";
import { createDemoStore } from "./demo-store";
import { el } from "./dom";
import type { Child } from "./dom";
import { createDropUpload } from "./drop-upload";
import { duplicateFilesDialog, duplicatesView } from "./duplicates";
import type { DuplicateChoice } from "./duplicates";
import { createEditDialogs } from "./edit-dialogs";
import { createEmptyAlbumCover } from "./empty-album-cover";
import { createFeaturedAlbum } from "./featured-album";
import { createFacePanel } from "./face-panel";
import { correctionLimit, personGone, samePerson } from "./faces";
import type { ConnectedPerson, NewName, Offer, Person, PersonPhotos } from "./faces";
import {
  connectDialog, correctDialog, faceImage, facesView, mergeDialog, photoTotal, removalEffect, removeFromPhotosDialog, renameDialog, separateDialog,
} from "./faces-view";
import { field, submitForm } from "./forms";
import { GalleryApiError, isMissing, isTransient } from "./gallery-api";
import { createGreeting, firstNameOf } from "./greetings";
import { icon } from "./icons";
import { loadMedia } from "./media";
import { memberWith, roleHelp } from "./invitations";
import { confirmRoleChange, openInviteDialog } from "./invite-dialog";
import { createMapPage } from "./map-view";
import { createOnThisDay } from "./on-this-day";
import { calendarAddress, calendarPath, coordinatesFrom, mapAddress, mapPath, overviewOf, parseCalendar, parseMap } from "./overview";
import type { CalendarQuery, MapQuery } from "./overview";
import type { OverviewPage, OverviewPageOptions } from "./overview-page";
import { createPasteUpload } from "./paste-upload";
import { albumDate, byPeriod, formatDate, localDay, photoDate } from "./photo-dates";
import { createPhotoGrid } from "./photo-grid";
import type { PhotoSelection, SelectionAction } from "./photo-grid";
import { visibleThumbnail } from "./photo-motion";
import { readMetadata } from "./photo-properties";
import { createResponsesPanel } from "./photo-responses";
import { createPhotoViewer } from "./photo-viewer";
import type { PhotoViewer } from "./photo-viewer";
import { createAlbumSearchSetting } from "./album-search-view";
import { createRecognitionPages } from "./recognition/recognition-pages";
import { binView } from "./recycle-bin";
import { settingsView } from "./settings-view";
import { createShell } from "./shell";
import { nameOf, roles, ValidationError } from "./store";
import type { Album, Deletion, FavoritePhoto, FoundPhoto, GalleryStore, Photo, Role, StorageUsage, User } from "./store";
import { storageView } from "./storage-view";
import { storageCurrency } from "./storage-settings";
import { tagsOf } from "./tags";
import { createThumbnails } from "./thumbnails";
import type { LoadThumbnail } from "./thumbnails";
import { createUploadHistory } from "./upload-history";
import { createUploadLimit, mostUploads } from "./upload-limit";
import type { UploadItem, UploadSelection } from "./upload-queue";
import { profileInformation } from "./user-profile";
import type { ProfileInformation } from "./user-profile";
import { parseSearch, searchAddress, searchPath, searchQuery } from "./search";
import type { SearchQuery } from "./search";
import { createSearchView } from "./search-view";
import type { SearchState } from "./search-view";

type GalleryView =
  | { name: "albums" }
  | { name: "album"; id: string; photoId?: string }
  | { name: "users"; albumId: string }
  | { name: "activity" | "details" | "bin" | "duplicates" | "faces"; albumId: string }
  | { name: "face"; albumId: string; personId: string; photoId?: string }
  | { name: "favorites"; photoId?: string }
  | { name: "search"; query: SearchQuery; photoId?: string; isGuess?: boolean }
  // Without an album they are about all of them.
  | { name: "map"; photoId?: string } & MapQuery
  | { name: "calendar"; photoId?: string } & CalendarQuery
  | { name: "access" }
  | { name: "storage" };

type ResolvedView = GalleryView | { name: "profile" | "settings"; returnTo: GalleryView };
type View = ResolvedView | { name: "alias"; alias: string; previous?: ResolvedView };

function albumIdOf(view: View): string {
  if (view.name === "album") return view.id;
  return "albumId" in view ? view.albumId : "";
}

/** Albums, their photos, the favorites, searches, the map and the calendar have addresses; everything else is at the start page. */
function viewAddress(view: View, aliasOf?: (id: string) => string | undefined): string {
  if (view.name === "search") return searchAddress(view.query);
  if (view.name === "favorites") return favoritesAddress;
  if (view.name === "map") return mapAddress(view);
  if (view.name === "calendar") return calendarAddress(view);
  if (view.name === "alias") return `/a/${view.alias}`;
  const albumId = albumIdOf(view);
  return albumId ? addressOf({ albumId, photoId: view.name === "album" || view.name === "face" ? view.photoId : undefined }, aliasOf?.(albumId)) : "/";
}

/** The view at the current address. Its history entry knows more, such as which page of the album was open. */
function viewHere(addressOfView: (view: View) => string): View {
  const known = history.state as View | null;
  if (window.location.pathname === searchPath) {
    return {
      name: "search", query: parseSearch(window.location.search),
      ...(known?.name === "search" && { photoId: known.photoId, isGuess: known.isGuess }),
    };
  }
  if (window.location.pathname === mapPath) {
    return { name: "map", ...parseMap(window.location.search), photoId: known?.name === "map" ? known.photoId : undefined };
  }
  if (window.location.pathname === calendarPath) {
    return { name: "calendar", ...parseCalendar(window.location.search), photoId: known?.name === "calendar" ? known.photoId : undefined };
  }
  const alias = albumAliasAt(window.location.pathname);
  if (known?.name && (addressOfView(known) === window.location.pathname || viewAddress(known) === window.location.pathname)) return known;
  if (alias) return { name: "alias", alias, previous: known && known.name !== "alias" ? known : undefined };
  if (window.location.pathname === favoritesAddress) return { name: "favorites" };
  const place = placeAt(window.location.pathname);
  return place ? { name: "album", id: place.albumId, photoId: place.photoId } : { name: "albums" };
}

const count = (total: number, noun: string) =>
  `${total} ${noun}${total === 1 ? "" : "s"}`;

/** Why somebody could not be corrected in a photo. */
const reasonsNotChanged: Readonly<Record<string, string>> = {
  untagged: "the person is not tagged there any more",
  gone: "no longer in the album",
};

const joinDetails = (...details: string[]) =>
  details.filter(Boolean).join(" · ");

function canDisplay(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

/**
 * Shows either the isolated demo or a server-backed signed-in gallery.
 *
 * Returns a function that logs out, as the gallery's own button does.
 */
export function startGallery(
  container: HTMLElement,
  signedInUser: Omit<User, "id"> & ProfileInformation,
  onLogout: () => void,
  galleryStore?: GalleryStore,
  session?: {
    /** Leaves the signed-in gallery and opens the demo. */
    onDemo: () => void;
  },
): () => void {
  const healthPosition = document.getElementById("api-health-position");
  const appearance = document.querySelector(".appearance");
  const appearancePosition = appearance?.parentElement;
  const healthIndicator = document.getElementById("api-health");
  if (!healthPosition || !healthIndicator) {
    throw new Error("API health indicator is missing.");
  }
  const store: GalleryStore = galleryStore ?? createDemoStore(signedInUser);
  const addressOfView = (view: View) => viewAddress(view, (id) => store.album(id)?.alias);
  const emptyAlbumCover = createEmptyAlbumCover();
  const photoUrls = new Set<string>();
  const edits = createEditDialogs({
    store, photoUrls, openDialog,
    onChange(albumId) {
      if (!active) return;
      facesChanged = true;
      if (!listsPhotosOf(albumId)) {
        refreshAlbums();
        updateShell();
        return;
      }
      // Whoever left the editor while it was saving may be in the grid already.
      renderAgain();
    },
    onFailure: (message) => { if (active) announce(message, true); },
  });
  const uploads = createUploadHistory({
    verb: store.persistent ? "Uploading" : "Adding",
    listed: store.persistent === true,
    // The server refuses larger photos.
    sizeLimit: store.persistent ? 25_000_000 : undefined,
    limit: createUploadLimit({ most: store.persistent ? mostUploads : 1 }),
    find: (albumId, digests) => store.findPhotos(albumId, digests),
    upload: (item, file, onSent) => store.uploadPhoto?.(item.albumId, file, item.position, onSent) ?? addToDemo(item, file),
    isTransient,
    onSettled: (chosen) => { void finishUploads(chosen); },
    onReview: () => {
      const [next] = uploads.reviews();
      if (next) reviewDuplicates(next);
    },
  });
  /** What the demo did since it last told about it. */
  let additions: { accepted: number; rejected: string[] } = { accepted: 0, rejected: [] };
  const acceptedPhotos = store.persistent ? "image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" : "image/*";
  /** The album on screen that takes dropped and pasted photos. */
  let dropAlbumId = "";
  let openedViewer: PhotoViewer | undefined;
  let afterViewerClose: (() => void) | undefined;
  const thumbnails = createThumbnails();
  // The sidebar outlives each page, and so do its small covers.
  const sidebarThumbnails = createThumbnails();
  const albumImprint = createAlbumImprint(thumbnails.add);
  const greeting = createGreeting(firstNameOf(signedInUser));
  const sidebarCovers = new Map<string, { source: string; element: HTMLElement }>();
  let view: View = { name: "albums" };
  let active = true;
  let navigation = 0;
  let usage: StorageUsage | undefined;
  let albumsPage: ReturnType<typeof createAlbumsView> | undefined;
  let featuredBanner: ReturnType<typeof createFeaturedAlbum> | undefined;
  let savingFeatured = false;
  let photoGrid: ReturnType<typeof createPhotoGrid> | undefined;
  let searchPage: ReturnType<typeof createSearchView> | undefined;
  /** The map or the calendar. */
  let overviewPage: Omit<OverviewPage<unknown>, "change"> & { change: (view: View) => void } | undefined;
  const searchState: SearchState = { address: "", goal: 0, filtersOpen: false, showsWeak: false };
  const albumsState = { query: "" };
  const accessState: AccessViewState = { mode: "person", filter: noFilter };
  let selection: PhotoSelection & { albumId: string } = { albumId: "", active: false, ids: new Set(), promptDismissed: false };
  /** Comments that were not sent yet. */
  const commentDrafts = new Map<string, string>();
  /** Which copies to keep, as chosen on the duplicates page. */
  const keptCopies = new Set<string>();
  /** The people tagged in the album, for its Faces page. */
  let people: readonly Person[] = [];
  /** Whose photos are shown. Nobody, if the person is gone. */
  let person: PersonPhotos | undefined;
  let personSelection: PhotoSelection & { personId: string } = { personId: "", active: false, ids: new Set(), promptDismissed: true };
  /** People were tagged in a photo while it was open. */
  let facesChanged = false;
  /** A month chosen in the sidebar while another page was open. */
  let pendingPeriod: string | undefined;
  /** The address leads to a photo that this album does not have, or not any more. */
  let photoMissing = false;
  /** Where that photo went, as far as this person may know. */
  let moved: FoundPhoto | undefined;
  /** A link already shows its photo, or is about to, but the album's other photos aren't known yet. */
  let isPartial = false;
  /** The photo that was closed last. If that was before its page came, the page begins there. */
  let leftPhotoId = "";

  const status = el("p", { className: "gallery-status" });
  status.setAttribute("role", "status");
  const content = el("main", { className: "gallery-content" });
  const profile = profileInformation(signedInUser);
  const providerBadges = ["Google", "Microsoft"]
    .filter((provider) => signedInUser.providerBadgeNeeded === true && profile.provider.split(" / ").some(
      (label) => label === provider || label === `${provider} (linked accounts)`,
    ))
    .map((provider) => {
      const badge = el("span", {
        className: `provider-badge provider-${provider.toLowerCase()}`,
        title: profile.provider,
      }, ...(provider === "Google" ? ["G"] : Array.from({ length: 4 }, () => el("span"))));
      badge.setAttribute("aria-hidden", "true");
      return badge;
    });
  const profileRole = el("span", { className: "profile-role" });
  const profileButton = el("button", {
    type: "button",
    className: "profile-link",
    onclick: () => {
      if (view.name !== "profile") navigate({ name: "profile", returnTo: pageBehind() });
    },
  }, el("span", { className: "profile-avatar" }, icon("person")), ...providerBadges,
  el("span", { className: "profile-text" }, el("span", { className: "profile-name" }, profile.name), profileRole));
  profileButton.querySelector(".profile-avatar")!.setAttribute("aria-hidden", "true");

  function labelProfile(role?: Role): void {
    profileRole.textContent = role ? `Album role: ${role}` : "Profile";
    profileButton.setAttribute("aria-label", `${joinDetails(profile.name, profileRole.textContent)}.` +
      `${providerBadges.length ? ` ${profile.provider}.` : ""} Open your profile`);
  }
  labelProfile();

  const accessButton = el("button", {
    type: "button",
    className: "nav-item",
    hidden: true,
    onclick: () => { if (view.name !== "access") navigate({ name: "access" }); },
  }, icon("people"), el("span", { className: "nav-label" }, "Who has access"));
  const storageButton = el("button", {
    type: "button",
    className: "nav-item",
    hidden: true,
    onclick: () => { if (view.name !== "storage") navigate({ name: "storage" }); },
  }, icon("storage"), el("span", { className: "nav-label" }, "Storage overview"));
  const settingsButton = el("button", {
    type: "button",
    className: "nav-item",
    onclick: () => { if (view.name !== "settings") navigate({ name: "settings", returnTo: pageBehind() }); },
  }, icon("settings"), el("span", { className: "nav-label" }, "Settings"));
  /** Where the profile and the settings lead back to. */
  const pageBehind = (): GalleryView => "returnTo" in view ? view.returnTo : view.name === "alias" ? { name: "albums" } : view;

  let clearStatus = 0;
  /** Problems stay until something else happens; confirmations make way for the photos again. */
  function announce(message: string, isError = false, quiet = false): void {
    window.clearTimeout(clearStatus);
    status.textContent = message;
    status.classList.toggle("is-error", isError);
    status.classList.toggle("visually-hidden", quiet);
    if (message && !isError && !quiet) clearStatus = window.setTimeout(() => announce(""), 8000);
  }

  /** A closed dialog still owns its history entry until the browser reports Back. */
  function navigateAfterViewerClose(action: () => void): void {
    if (openedViewer?.dialog.isConnected && !openedViewer.dialog.open) afterViewerClose = action;
    else action();
  }

  /** Adds a page to the history, or a photo that opens over the current page. */
  function addToHistory(next: View): void {
    // Closing the photo shows the one it went on to, see onPopState. An iPhone would still return to the old place after that.
    history.scrollRestoration = "photoId" in next && next.photoId ? "manual" : "auto";
    history.pushState(next, "", addressOfView(next));
    history.scrollRestoration = "auto";
  }

  function navigate(next: View, period?: string): void {
    navigateAfterViewerClose(() => {
      pendingPeriod = period;
      addToHistory(next);
      void show(next);
    });
  }

  /** Replaces the page and ends whatever belonged to the previous one. */
  function setContent(...nodes: Child[]): void {
    photoGrid?.dispose();
    photoGrid = undefined;
    albumsPage = undefined;
    featuredBanner = undefined;
    // It notes where the person was, so it needs the page as it is.
    searchPage?.dispose();
    searchPage = undefined;
    overviewPage?.dispose();
    overviewPage = undefined;
    dropAlbumId = "";
    // The settings page borrows the appearance button; it must survive the page.
    if (appearance && content.contains(appearance)) appearancePosition?.append(appearance);
    content.removeAttribute("aria-busy");
    content.replaceChildren(...nodes);
    thumbnails.prune();
  }

  const isOverview = (candidate: View) => candidate.name === "map" || candidate.name === "calendar";
  /** Whether the list of albums is all that a page needs before it can be shown. */
  const needsAlbumsOnly = (candidate: View) =>
    ["albums", "profile", "settings", "search", "access"].includes(candidate.name) || (isOverview(candidate) && !albumIdOf(candidate));

  /** Going back to a search leads to the results as they were; everything else is always current. */
  async function show(next: View, isReturn = false): Promise<void> {
    const current = ++navigation;
    const sameAlbum = albumIdOf(next) !== "" && albumIdOf(next) === albumIdOf(view) && content.querySelector("h1") !== null;
    const leftPersonId = sameAlbum && next.name === "faces" && view.name === "face" ? view.personId : "";
    view = next;
    isPartial = false;
    leftPhotoId = "";
    closeDialogs();
    let linked: Promise<FoundPhoto | undefined> | undefined;
    if (next.name === "search" && !isReturn) searchState.address = "";
    if (store.persistent) {
      const measuring = next.name === "storage";
      // Moving between the pages of one album keeps the current one until the next is ready.
      if (sameAlbum) content.setAttribute("aria-busy", "true");
      else setContent(el("p", { className: "loading" }, measuring ? "Measuring storage…" : "Loading gallery…"),
        ...(next.name === "albums" ? [loadingAlbums()] : []));
      announce(measuring ? "Measuring storage…" : "Loading…", false, true);
      try {
        if (next.name === "alias" && store.resolveAlbumAlias) {
          const { alias } = next;
          const listed = () => store.albums().find((album) => album.alias === alias)?.id;
          // The page needs the list of albums anyway, and it has the short address of every album this person can open.
          if (!listed()) await store.load?.();
          if (!active || current !== navigation) return;
          const id = listed() ?? await store.resolveAlbumAlias(alias);
          if (!active || current !== navigation) return;
          const previous = next.previous;
          const resolved = previous && albumIdOf(previous) === id ? previous : { name: "album", id } as const;
          history.replaceState(resolved, "", addressOfView(next));
          view = next = resolved;
        }
        // The settings and the version stay readable without a connection.
        if (next.name === "settings") {
          await store.load?.().catch((reason: unknown) => {
            if (reason instanceof GalleryApiError && reason.noAccess) throw reason;
          });
        } else if (needsAlbumsOnly(next)) await store.load?.();
        else if (next.name === "storage") {
          const measured = await store.storageUsage?.(storageCurrency.value);
          if (current === navigation) usage = measured;
        } else if (next.name === "favorites") {
          await store.load?.();
          if (hasFavorites()) await store.loadFavorites?.();
        } else {
          await loadAlbum(albumIdOf(next), (album) => {
            if (current !== navigation || next.name !== "album" || !next.photoId || album.role === null) return;
            isPartial = true;
            linked = openLinked(next, next.photoId);
          });
          if (current === navigation) {
            isPartial = false;
            openedViewer?.refresh();
          }
          const opened = store.album(albumIdOf(next));
          if (next.name === "bin" && opened && mayEdit(opened)) await store.loadBin?.(next.albumId);
          if (next.name === "activity" && opened?.activityDays) await store.loadActivity?.(next.albumId);
          // Only the details tell which files are identical, and who may delete them.
          if (next.name === "duplicates") await store.loadPhotos(next.albumId);
          await loadFaces(next);
        }
      } catch (reason) {
        if (!active || current !== navigation) return;
        // A photo that a link already shows stays open, unless it is no longer for this person.
        if (reason instanceof GalleryApiError && [403, 404].includes(reason.status)) closeDialogs();
        if (reason instanceof GalleryApiError && reason.noAccess) {
          showNoAccess();
          return;
        }
        if (next.name === "alias" && isMissing(reason)) {
          announce("");
          render();
          content.querySelector<HTMLElement>("h1")?.focus();
          return;
        }
        if (albumIdOf(next)) forgetInaccessible(albumIdOf(next), reason);
        announce(reason instanceof Error ? reason.message : "The gallery could not be loaded.", true);
        setContent(
          backButton("All albums", { name: "albums" }),
          el("p", {}, "This page could not be loaded. Nothing was changed."),
          el("div", { className: "access-actions" },
            el("button", { type: "button", className: "button primary", onclick: () => void show(view) }, "Retry"),
            el("button", { type: "button", className: "button", onclick: logOut }, "Log out")),
        );
        return;
      }
    } else if (next.name === "faces" || next.name === "face") await loadFaces(next);
    if (!active || current !== navigation) return;
    announce("");
    const album = store.album(albumIdOf(next));
    photoMissing = false;
    /** The photo that is still to be opened. It can be open already, or even closed again. */
    const wantedPhotoId = () => view.name === "album" && !openedViewer?.dialog.isConnected ? view.photoId : undefined;
    const wantedId = wantedPhotoId();
    if (wantedId && album && album.role !== null && !album.photos.some(({ id }) => id === wantedId)) {
      const found = await (linked ?? store.findPhoto(album.id, wantedId).catch(() => undefined));
      if (!active || current !== navigation) return;
      photoMissing = !found?.photo;
      moved = found;
    }
    render();
    const tab = sameAlbum && content.querySelector<HTMLElement>('.tabs [aria-current="page"]');
    const leftPerson = leftPersonId && content.querySelector<HTMLElement>(`[data-person-id="${leftPersonId}"]`);
    const leftPhoto = leftPhotoId && photoButton(leftPhotoId);
    if (leftPerson) leftPerson.focus();
    else if (leftPhoto) focusPhoto(leftPhoto);
    else if (tab) focusInView(tab);
    else if (next.name === "search" && searchPage) {
      if (searchPage.restore()) content.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
      else {
        window.scrollTo(0, 0);
        if (next.query.q || isReturn) content.querySelector<HTMLElement>("h1")?.focus();
        else searchPage.focus();
      }
    } else {
      window.scrollTo(0, 0);
      content.querySelector<HTMLElement>("h1")?.focus();
    }
    if (pendingPeriod !== undefined) {
      const period = pendingPeriod;
      pendingPeriod = undefined;
      (photoGrid ?? albumsPage)?.jump(period);
    }
    // The page moved, so other photos need their details first.
    photoGrid?.layOut();
    const photoId = wantedPhotoId();
    if (photoId) openViewer(albumIdOf(view), photoId);
    if (next.name === "face" && next.photoId) {
      if (person && album && photosOfPerson(album).some(({ id }) => id === next.photoId)) openPersonPhoto(album, person, next.photoId);
      else {
        view = { name: "face", albumId: next.albumId, personId: next.personId };
        history.replaceState(view, "", addressOfView(view));
      }
    }
    if (next.name === "favorites" && next.photoId) openFavorite(next.photoId);
    if (needsAlbumsOnly(next)) void loadCoverDates();
    if (next.name === "activity" && album?.activityDays) void markActivitySeen(next.albumId);
  }

  /** The page keeps its mark until the next visit; it is only a hint, so a failure needs no message. */
  async function markActivitySeen(albumId: string): Promise<void> {
    try {
      await store.markActivitySeen(albumId);
    } catch {
      return;
    }
    if (active && view.name === "activity" && view.albumId === albumId) updateShell();
  }

  /** Shows the photo of a link as soon as it is there. The page behind it follows with all photos of the album. */
  async function openLinked(link: View & { name: "album" }, photoId: string): Promise<FoundPhoto | undefined> {
    const current = navigation;
    const found = await store.findPhoto(link.id, photoId).catch(() => undefined);
    if (!found?.photo || !active || current !== navigation) return found;
    // The others can be faster. Then the photo was opened with them, and may already be closed.
    if (view === link && !openedViewer?.dialog.isConnected) {
      announce("");
      openViewer(link.id, photoId);
    } else showDetails();
    return found;
  }

  /** A link can lead to an album that is not in the list yet, or not any more. `onKnown` gets it before its photos are loaded. */
  async function loadAlbum(id: string, onKnown?: (album: Album) => void): Promise<void> {
    if (!store.album(id)) await store.load?.();
    const album = store.album(id);
    if (!album) return;
    onKnown?.(album);
    try {
      await store.loadAlbum?.(id);
    } catch (reason) {
      if (!isMissing(reason)) throw reason;
      await store.load?.();
      if (store.album(id)) throw reason;
    }
  }

  /** Completes photos of an album, or all of them, and shows what is new about those on the page. */
  async function loadDetails(albumId: string, photoIds?: readonly string[]): Promise<readonly Photo[]> {
    const photos = await store.loadPhotos(albumId, photoIds);
    if (active) showDetails();
    return photos;
  }

  function showDetails(): void {
    const album = store.album(albumIdOf(view));
    const photos = album && (view.name === "album" ? album.photos : view.name === "face" ? photosOfPerson(album) : undefined);
    // While the next page of the album loads, the grid is still the one of the page before.
    const isCurrent = !content.hasAttribute("aria-busy");
    // Photos that somebody deleted or changed meanwhile leave their places.
    if (photos && isCurrent && photoGrid?.update(photos) === false) renderAgain();
    openedViewer?.refresh();
  }

  /** Reads what the pages about tagged people show. */
  async function loadFaces(next: View): Promise<void> {
    const current = navigation;
    const album = store.album(albumIdOf(next));
    if (!album?.faces || album.role === null) return;
    if (next.name === "faces") {
      const found = await store.faces.people(next.albumId);
      if (current === navigation) people = found;
    } else if (next.name === "face") {
      const found = await store.faces.person(next.albumId, next.personId).catch((reason: unknown) => {
        if (reason instanceof Error && reason.message === personGone) return undefined;
        throw reason;
      });
      // Somebody who left an album meanwhile sees the others.
      await Promise.all((found?.connected?.people ?? []).filter(({ albumId }) => albumId !== next.albumId)
        .map(({ albumId }) => loadAlbum(albumId)));
      if (current !== navigation) return;
      person = found;
      if (personSelection.personId !== next.personId) {
        personSelection = { personId: next.personId, active: false, ids: new Set(), promptDismissed: true };
      }
    }
  }

  /** The same human in each album that can be seen, that of the page first. */
  const partsOf = (album: Album, of: PersonPhotos): readonly ConnectedPerson[] =>
    of.connected?.people ?? [{ ...of, albumId: album.id, albumTitle: album.title, mayChange: mayEdit(album) }];

  /** The photos of the person on the page, from all albums. */
  const photosOfPerson = (album: Album, of = person): readonly FavoritePhoto[] => of ? partsOf(album, of).flatMap(({ albumId, photoIds }) => {
    const source = store.album(albumId);
    const wanted = new Set(photoIds);
    return source ? source.photos.filter(({ id }) => wanted.has(id)).map((photo) => ({ ...photo, albumId, albumTitle: source.title })) : [];
  }) : [];

  /** Whether the page lists photos of this album, which a change of a photo can affect. */
  const listsPhotosOf = (albumId: string) => (view.name === "album" || view.name === "face") && albumIdOf(view) === albumId;

  /** Undated albums take their place in time once the dates of their covers are known. */
  async function loadCoverDates(): Promise<void> {
    const undated = memberAlbums().filter(({ date, coverPhotoId, coverDates }) => !date && coverPhotoId && !coverDates);
    if (!store.loadCoverDates || !undated.length) return;
    await store.loadCoverDates(undated.map(({ id }) => id));
    if (!active) return;
    refreshAlbums();
    searchPage?.refreshAlbums();
    if (!albumIdOf(view) && !profileButton.hidden) updateShell();
  }

  const hasFavorites = () => store.hasFavorites?.() ?? true;
  const hasFeatured = () => store.hasFeatured?.() ?? true;
  const hasSearch = () => store.hasSearch?.() ?? true;
  const hasOverview = () => store.hasOverview?.() ?? true;
  const memberAlbums = () => store.albums().filter(({ role }) => role !== null);

  /** The server answers an album load with 403 or 404 once the album is closed to this user. */
  function forgetInaccessible(albumId: string, reason: unknown): void {
    if (reason instanceof GalleryApiError && [403, 404].includes(reason.status)) uploads.removeAlbum(albumId);
  }

  function showNoAccess(): void {
    uploads.clear();
    recognition.clear();
    announce("");
    profileButton.hidden = true;
    notice.hidden = true;
    shell.lock();
    setContent(
      pageHeader("You don't have access"),
      el("p", {}, `You're signed in as ${profile.email}, but you aren't a member of any album.`),
      el("p", {}, "Ask an album Admin to add this email address, then reload this page."),
      el("div", { className: "access-actions" },
        el("button", { type: "button", className: "button primary", onclick: logOut }, "Sign out"),
        ...(session ? [el("button", { type: "button", className: "button", onclick: () => leave(session.onDemo) },
          "Sign out and try the demo")] : []),
      ),
    );
    content.querySelector<HTMLElement>("h1")?.focus();
  }

  function render(): void {
    // The page would show the album with one photo.
    if (isPartial) return;
    const position = window.scrollY;
    uploads.sync(store.albums());
    profileButton.hidden = false;
    storageButton.hidden = !store.canViewStorage?.();
    if (view.name === "storage") storageButton.setAttribute("aria-current", "page");
    else storageButton.removeAttribute("aria-current");
    notice.hidden = store.persistent === true;
    const album = store.album(albumIdOf(view));
    labelProfile(album && roleIn(album));
    if (view.name === "profile") profileButton.setAttribute("aria-current", "page");
    else profileButton.removeAttribute("aria-current");
    if (view.name === "settings") settingsButton.setAttribute("aria-current", "page");
    else settingsButton.removeAttribute("aria-current");
    if (view.name === "profile") {
      setContent(...profileView(view.returnTo));
    } else if (view.name === "settings") {
      setAdminContent(
        backButton("Return to gallery", view.returnTo),
        pageHeader("Settings"),
        ...settingsView({
          appearance: appearance ?? null,
          hasOverview: hasOverview(),
          onStorage: store.canViewStorage?.() ? () => navigate({ name: "storage" }) : undefined,
        }),
      );
    } else if (view.name === "access") {
      setAdminContent(
        backButton("All albums", { name: "albums" }),
        pageHeader("Who has access"),
        ...accessView({
          albums: accessAlbums(),
          state: accessState,
          load: async (id) => await store.loadUsers?.(id) ??
            (store.album(id)?.users ?? []).map((user) => ({ ...user, isSelf: user.id === store.currentUser.id })),
          onAlbum: (albumId) => navigate({ name: "users", albumId }),
        }),
      );
    } else if (view.name === "storage" && usage) {
      setAdminContent(
        backButton("All albums", { name: "albums" }),
        pageHeader("Storage by album"),
        ...storageView(usage, {
          currency: storageCurrency.value,
          onAlbum: (id) => navigate({ name: "album", id }),
          measure: () => store.storageUsage!(storageCurrency.value),
          announce,
        }),
      );
    } else if (view.name === "favorites") {
      showFavorites();
    } else if (view.name === "search") {
      showSearch(view);
    } else if (isOverview(view) && !albumIdOf(view)) {
      showOverview();
    } else if (!album && (albumIdOf(view) || view.name === "alias")) {
      setContent(
        backButton("All albums", { name: "albums" }),
        pageHeader("Album not found"),
        el("p", { className: "empty-state" }, isDemoPlace({ albumId: albumIdOf(view) }) ? demoIsTemporary
          : "The album may have been deleted, or the link may be incomplete."),
      );
    } else if (!album) {
      showAlbums();
    } else if (album.role === null) {
      setContent(
        backButton("All albums", { name: "albums" }),
        pageHeader(album.title),
        el("p", { className: "empty-state" }, "You are not a member of this album. Only its title is visible; photos, details and people are private."),
      );
    } else if (photoMissing) {
      const place = moved?.place;
      const target = place && store.album(place.albumId);
      setContent(
        backButton("All albums", { name: "albums" }),
        pageHeader(moved ? "This photo was moved" : "Photo not found"),
        el("div", { className: "empty-state" },
          el("p", {}, target ? `It is now in "${target.title}".`
            : moved ? `It is no longer in "${album.title}", but in an album that you are not a member of.`
              : `This photo is not in "${album.title}". It may have been deleted, or the link may be incomplete.`),
          el("div", { className: "access-actions" },
            ...(target ? [el("button", {
              type: "button", className: "button primary",
              onclick: () => navigate({ name: "album", id: target.id, photoId: place.photoId }),
            }, "Open the photo")] : []),
            el("button", {
              type: "button", className: `button${target ? "" : " primary"}`, onclick: () => navigate({ name: "album", id: album.id }),
            }, target ? `Open "${album.title}"` : "Open the album"))),
      );
    } else if (isOverview(view)) {
      showOverview(album);
    } else if (view.name === "users") {
      setContent(...albumHeader(album, "users"), ...usersView(album));
    } else if (view.name === "activity" && album.activityDays) {
      setContent(...albumHeader(album, "activity"), ...activityPage(album));
    } else if (view.name === "faces" && album.faces) {
      setContent(...albumHeader(album, "faces"), ...recognition.facesPage(album, people, (shown) => facesView({
        photos: album.photos, people: shown, canTag: mayEdit(album), load: thumbnails.add,
        onOpen: (personId) => navigate({ name: "face", albumId: album.id, personId }),
      })));
    } else if (view.name === "face" && album.faces) {
      showPerson(album);
    } else if (view.name === "bin" && mayEdit(album)) {
      setContent(...binPage(album));
    } else if (view.name === "duplicates" && mayEdit(album)) {
      setContent(...duplicatesPage(album));
    } else if (view.name !== "album") {
      setContent(...albumHeader(album, "details"), ...detailsView(album));
    } else {
      showPhotos(album);
    }
    updateShell();
    if (photoGrid) {
      // The page was too short for its position until the photos had their places.
      photoGrid.layOut();
      window.scrollTo({ top: position, behavior: "instant" });
      photoGrid.layOut();
      photoGrid.reportPeriod();
    }
  }

  /** Builds the page again. What had the focus gets it back, or the heading if it is gone. */
  function renderAgain(): void {
    const focused = content.contains(document.activeElement) ? document.activeElement : null;
    const photoId = focused?.closest<HTMLElement>("[data-photo-id]")?.dataset.photoId;
    render();
    if (!focused) return;
    // A button that is still at work has a new one without this mark.
    focused.removeAttribute("aria-busy");
    const next = photoId ? photoButton(photoId)
      : [...content.querySelectorAll<HTMLElement>(focused.tagName)].find((candidate) => candidate.isEqualNode(focused));
    (next ?? content.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
  }

  const roleIn = (album: Album) => album.role ?? album.users.find((user) => user.id === store.currentUser.id)?.role;
  const mayEdit = (album: Album | undefined) => !store.persistent || (album?.role !== "Reader" && album?.role !== null);
  const accessAlbums = () => store.albums().filter((album) => seesAccess(roleIn(album)));
  const isAdmin = (album: Album) => !store.persistent || album.role === "Admin";

  function updateShell(): void {
    const album = store.album(albumIdOf(view));
    const member = album && album.role !== null ? album : undefined;
    const albums = memberAlbums();
    accessButton.hidden = !accessAlbums().length;
    if (view.name === "access") accessButton.setAttribute("aria-current", "page");
    else accessButton.removeAttribute("aria-current");
    const periods = member ? (view.name === "face" ? byPeriod(photosOfPerson(member), favoriteDate, false, "year") : byPeriod(member.photos, (photo) => photoDate(photo, member)))
      : view.name === "favorites" ? byPeriod(store.favorites(), favoriteDate)
      : view.name === "search" ? byPeriod(searchPage?.photos() ?? [], favoriteDate)
      : album ? [] : byPeriod(albums, albumDate, true);
    shell.update({
      albums,
      onAlbumsPage: view.name === "albums",
      hasSearch: hasSearch(),
      onSearchPage: view.name === "search",
      hasFavorites: hasFavorites(),
      onFavoritesPage: view.name === "favorites",
      hasOverview: hasOverview(),
      onMapPage: view.name === "map" && !view.albumId,
      onCalendarPage: view.name === "calendar" && !view.albumId,
      albumId: member?.id ?? "",
      timeline: overviewPage?.timeline() ?? periods.map(({ key, items }) => ({ key, total: items.length })),
      timelineByYear: view.name === "face",
    });
  }

  function openPeriod(key: string): void {
    if (overviewPage?.jump(key)) return;
    const id = albumIdOf(view);
    if (id ? view.name === "face" || view.name === "album" && !photoMissing : ["albums", "favorites", "search"].includes(view.name)) {
      (photoGrid ?? searchPage ?? albumsPage)?.jump(key);
      return;
    }
    navigate(id ? { name: "album", id } : { name: "albums" }, key);
  }

  /** Dialogs live outside the content, so re-rendering never discards them. */
  function openDialog(dialog: HTMLDialogElement): void {
    container.append(dialog);
    dialog.showModal();
  }

  function closeDialogs(): void {
    container.querySelectorAll("dialog").forEach((dialog) => {
      dialog.onclose = null;
      dialog.close();
      dialog.remove();
    });
  }

  /**
   * Photos far from the visible area get their button only now.
   * The search page can show a photo twice: among the results and among the guesses.
   */
  const photoButton = (photoId: string, isGuess = view.name === "search" && view.isGuess) =>
    (isGuess ? undefined : (photoGrid ?? searchPage ?? overviewPage)?.buttonOf(photoId)) ??
    content.querySelector<HTMLElement>(`${isGuess ? ".search-guesses " : ""}[data-photo-id="${CSS.escape(photoId)}"]`);
  const thumbnailOf = (photoId: string, isGuess?: boolean) =>
    visibleThumbnail(photoButton(photoId, isGuess)?.querySelector("img") ?? null);

  /** Gives a photo the focus and brings it into view. Without its button, the heading gets the focus and the page stays where it is. */
  function focusPhoto(button: HTMLElement | null | undefined): void {
    if (!button) {
      content.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
      return;
    }
    focusInView(button);
  }

  /** Behind an open viewer nothing gets the focus, but the page still moves to the element. */
  function focusInView(element: HTMLElement): void {
    element.focus();
    const { top, bottom } = element.getBoundingClientRect();
    // Safari scrolls to it only after a moment, and not at all if something else moves the page before.
    if (top < 0 || bottom > window.innerHeight) element.scrollIntoView({ behavior: "instant", block: "center" });
  }

  function showViewer(viewer: PhotoViewer, photoId: string, slideshow: boolean): void {
    // Before the dialog hides the scroll bar of the page. With more room, the photo would no longer be where it was seen.
    const thumbnail = photoButton(photoId)?.querySelector("img") ?? null;
    openDialog(viewer.dialog);
    openedViewer = viewer;
    if (slideshow) viewer.startSlideshow();
    else viewer.appear(visibleThumbnail(thumbnail));
  }

  function backButton(label: string, target: View): HTMLElement {
    return el(
      "button",
      {
        type: "button",
        className: "back-link",
        onclick: () => navigate(target),
      },
      `← ${label}`,
    );
  }

  function pageHeader(title: string, ...actions: Child[]): HTMLElement {
    return el(
      "div",
      { className: "page-header" },
      el("h1", { tabIndex: -1 }, title),
      ...actions,
    );
  }

  function setAdminContent(...nodes: Child[]): void {
    setContent(el("div", { className: "admin-page" }, ...nodes));
  }

  function profileView(returnTo: GalleryView): Node[] {
    const placeholder = el("span", { className: "profile-placeholder" }, icon("person"));
    const avatar = el("div", { className: "profile-picture" }, placeholder);
    if (profile.imageUrl) {
      const image = el("img", {
        src: profile.imageUrl,
        alt: `Avatar for ${profile.name}`,
        referrerPolicy: "no-referrer",
        onerror: () => {
          image.remove();
          placeholder.hidden = false;
        },
      });
      placeholder.hidden = true;
      avatar.append(image);
    }
    const memberships = store.albums().flatMap((album) => {
      const role = roleIn(album);
      return role ? [el("li", {}, el("button", {
        type: "button", className: "back-link", onclick: () => navigate({ name: "album", id: album.id }),
      }, album.title), el("span", { className: "muted" }, role))] : [];
    });
    return [
      backButton("Return to gallery", returnTo),
      pageHeader("Your profile"),
      el("section", { className: "profile-details" },
        avatar,
        el("dl", {},
          el("dt", {}, "Name"), el("dd", {}, profile.name),
          el("dt", {}, "Email"), el("dd", {}, profile.email),
          el("dt", {}, "Sign-in provider"), el("dd", {}, profile.provider),
        ),
      ),
      el("section", { className: "account-section" },
        el("h2", {}, "Album roles"),
        memberships.length
          ? el("ul", { className: "profile-memberships" }, ...memberships)
          : el("p", {}, "You do not belong to any albums yet."),
        el("p", { className: "muted" }, "Roles apply to individual albums, not to the application as a whole."),
      ),
      el("section", { className: "account-section" }, el("div", { className: "access-actions" },
        el("button", { type: "button", className: "button", onclick: () => navigate({ name: "settings", returnTo }) }, "Open settings"),
        el("button", { type: "button", className: "button", onclick: logOut }, "Log out"))),
    ];
  }

  function refreshAlbums(): void {
    featuredBanner?.refresh();
    albumsPage?.refresh();
  }

  /** The chosen album, as long as it is among those this person can open. */
  function featuredAlbum(): Album | null | undefined {
    if (!hasFeatured()) return null;
    const id = store.featuredAlbumId();
    return id === undefined ? undefined : memberAlbums().find((album) => album.id === id) ?? null;
  }

  /** Puts an album at the top of All albums instead of the previous one, or removes that with null. */
  async function featureAlbum(id: string | null, button: HTMLElement): Promise<void> {
    if (savingFeatured) return;
    savingFeatured = true;
    button.setAttribute("aria-busy", "true");
    const title = store.album(id ?? store.featuredAlbumId() ?? "")?.title ?? "The album";
    try {
      await store.featureAlbum(id);
      if (!active) return;
      refreshAlbums();
      announce(id ? `“${title}” is now featured at the top of All albums. Only you see this.`
        : `“${title}” is no longer featured. The album itself did not change.`);
    } catch (reason) {
      if (!active) return;
      if (reason instanceof GalleryApiError && reason.noAccess) showNoAccess();
      else announce(`Your featured album was not changed. ${reason instanceof Error ? reason.message : "Please retry."}`, true);
    } finally {
      savingFeatured = false;
      button.removeAttribute("aria-busy");
    }
  }

  function featureButton(album: Album): HTMLElement[] {
    if (!hasFeatured() || album.role === null) return [];
    const isFeatured = () => store.featuredAlbumId() === album.id;
    const label = () => isFeatured() ? "Remove from featured" : "Feature album";
    const button = el("button", {
      type: "button", className: "button",
      onclick: async () => {
        await featureAlbum(isFeatured() ? null : album.id, button);
        button.textContent = label();
      },
    }, label());
    return [button];
  }

  function showAlbums(): void {
    const canCreate = !store.persistent || store.canCreateAlbum?.() === true;
    const create = () => openDialog(albumDialog());
    const page = createAlbumsView({
      albums: () => store.albums(),
      state: albumsState,
      hasSearch: hasSearch(),
      canCreate,
      roleOf: roleIn,
      cover: albumCover,
      featured: hasFeatured() ? {
        id: () => store.featuredAlbumId(),
        onChoose: (id, button) => void featureAlbum(id, button),
      } : undefined,
      onOpen: (id) => navigate({ name: "album", id }),
      onCopyLink: (id) => void copyAlbumLink(id),
      onCreate: create,
    });
    const banner = createFeaturedAlbum({
      featured: featuredAlbum,
      cover: bannerCover,
      onOpen: (id) => navigate({ name: "album", id }),
      onRemove: async (button) => {
        await featureAlbum(null, button);
        if (button.isConnected && !featuredAlbum()) content.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
      },
      onRetry: async () => {
        announce("Loading your featured album…", false, true);
        try {
          await store.loadFeatured?.();
        } catch (reason) {
          if (active) announce(reason instanceof Error ? reason.message : "Your featured album could not be loaded.", true);
          return false;
        }
        if (!active) return false;
        announce("");
        albumsPage?.refresh();
        return true;
      },
    });
    const memories = createOnThisDay({
      onThisDay: (today) => hasOverview() ? store.onThisDay(today) : Promise.resolve([]),
      load: thumbnails.add,
      onOpen: (date) => navigate({ name: "calendar", albumId: "", month: date.slice(0, 7), date }),
      onHide: () => {
        content.querySelector<HTMLElement>("h1")?.focus();
        announce("Hidden in this browser. You can show it again in Settings.");
      },
    });
    setContent(
      el("div", { className: "page-header albums-header" },
        el("h1", { tabIndex: -1 }, "All albums"),
        el("div", { className: "albums-heading" },
          el("p", { className: "greeting" }, el("span", {}, greeting())), page.summary),
        el("div", { className: "page-actions" },
          ...(hasSearch() ? [el("button", {
            type: "button", className: "button", onclick: () => navigate({ name: "search", query: searchQuery() }),
          }, icon("search"), "Search")] : []),
          el("button", { type: "button", className: "button primary", onclick: create, disabled: !canCreate },
            icon("plus"), "Create album"))),
      banner.element,
      memories.element,
      ...page.nodes,
    );
    albumsPage = page;
    featuredBanner = banner;
    void memories.begin();
  }

  /** The server resolves its own default cover; the demo falls back to the first photo. */
  function coverPhoto(album?: Album): Photo | undefined {
    return album?.photos.find(({ id }) => id === album.coverPhotoId) ??
      (store.persistent ? undefined : album?.photos[0]);
  }

  /** The banner is much larger than any other cover, and always in view. */
  const bannerCover = (album: Album) => albumCover(album, (image, link, failed) => void loadMedia(image, link, "preview", failed));

  function albumCover(album: Album, load: LoadThumbnail = thumbnails.add): HTMLElement {
    const missing = (text: string) => el("span", { className: "album-cover" }, text);
    if ((album.photoCount ?? album.photos.length) === 0) {
      return emptyAlbumCover(album.id, store.albums().filter((album) => (album.photoCount ?? album.photos.length) === 0));
    }
    if (album.cover) {
      const image = el("img", { className: "album-cover", alt: "" });
      const cover = coverMedia(image);
      frameCover(image, album.coverFraming);
      load(image, album.cover, () => image.replaceWith(missing("Cover unavailable")));
      return cover;
    }
    const url = coverPhoto(album)?.url;
    if (url) {
      const image = el("img", { className: "album-cover", src: url, alt: "" });
      const cover = coverMedia(image);
      image.onerror = () => image.replaceWith(missing("Cover unavailable"));
      frameCover(image, album.coverFraming);
      return cover;
    }
    return missing("Cover unavailable");
  }

  function sidebarCover(album: Album): HTMLElement {
    const photo = coverPhoto(album);
    const source = [album.coverPhotoId ?? photo?.id, album.coverVersion, photo?.editVersion, JSON.stringify(album.coverFraming)].join();
    const known = sidebarCovers.get(album.id);
    if (known?.source === source) return known.element;
    const image = el("img", { alt: "" });
    frameCover(image, album.coverFraming);
    const element = el("span", { className: "nav-cover" });
    if (album.cover) {
      element.append(coverMedia(image));
      sidebarThumbnails.add(image, album.cover, () => element.replaceChildren());
    } else if (photo?.url) {
      image.src = photo.url;
      element.append(coverMedia(image));
    }
    sidebarCovers.set(album.id, { source, element });
    return element;
  }

  /** Edits the given album, or creates a new one when there is none. */
  function albumDialog(album?: Album): HTMLDialogElement {
    const title = el("input", {
      type: "text",
      maxLength: 100,
      value: album?.title ?? "",
    });
    const description = el("textarea", {
      rows: 3,
      maxLength: 1000,
      value: album?.description ?? "",
    });
    const location = el("input", {
      type: "text",
      maxLength: 100,
      value: album?.location ?? "",
    });
    const date = el("input", { type: "date", value: album?.date ?? "" });
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const heading = el(
      "h2",
      { id: "album-dialog-heading" },
      album ? "Edit album" : "Create album",
    );

    const optional = [field("Description (optional)", description), field("Location (optional)", location),
      field("Date (optional)", date, el("p", { className: "muted" },
        "Without one, the album is placed by its cover photo."))];
    const more = el("details", { className: "more-fields" }, el("summary", {}, "Add a description, location or date"), ...optional);

    async function save(): Promise<void> {
      if (date.validity.badInput) {
        more.open = true;
        throw new ValidationError("date", "Enter a complete date or clear it.");
      }
      const details = {
        title: title.value,
        description: description.value,
        location: location.value,
        date: date.value,
      };
      if (album) {
        await store.updateAlbum(album.id, details);
        if (!active || !dialog.isConnected) return;
        dialog.close();
        render();
        content.querySelector<HTMLElement>("h1")?.focus();
        announce("Album details saved.");
      } else {
        const created = await store.createAlbum(details);
        if (!active || !dialog.isConnected) return;
        navigate({ name: "album", id: created.id });
        announce(`Album "${created.title}" created.`);
      }
    }

    const form = el(
      "form",
      {
        noValidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
          if (submit.disabled) return;
          submit.disabled = true;
          await submitForm(error, { title, date }, save);
          submit.disabled = false;
        },
      },
      heading,
      field("Title", title),
      // A new album needs only a name; the rest can wait.
      ...(album ? optional : [more]),
      error,
      el(
        "div",
        { className: "form-actions" },
        el(
          "button",
          { type: "button", className: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
        el(
          "button",
          { type: "submit", className: "button primary" },
          album ? "Save" : "Create",
        ),
      ),
    );
    const dialog = el(
      "dialog",
      { className: "dialog", onclose: () => dialog.remove() },
      form,
    );
    dialog.setAttribute("aria-labelledby", heading.id);
    return dialog;
  }

  /** Asks before a deletion; the action closes the dialog when it succeeds. */
  function deletionDialog(
    label: string,
    message: HTMLElement,
    action: (dialog: HTMLDialogElement) => Promise<void>,
  ): HTMLDialogElement {
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const heading = el("h2", { id: "deletion-dialog-heading" }, `${label}?`);
    message.id = "deletion-dialog-message";
    const cancel = el("button", {
      type: "button", className: "button", autofocus: true, onclick: () => dialog.close(),
    }, "Cancel");
    const confirm = el("button", { type: "submit", className: "button danger" }, label);
    const dialog = el(
      "dialog",
      {
        className: "dialog",
        oncancel: (event) => { if (confirm.disabled) event.preventDefault(); },
        onclose: () => dialog.remove(),
      },
      el(
        "form",
        {
          onsubmit: async (event) => {
            event.preventDefault();
            if (confirm.disabled) return;
            confirm.disabled = cancel.disabled = true;
            confirm.textContent = "Deleting…";
            await submitForm(error, {}, () => action(dialog));
            confirm.disabled = cancel.disabled = false;
            confirm.textContent = label;
          },
        },
        heading,
        message,
        error,
        el("div", { className: "form-actions" }, cancel, confirm),
      ),
    );
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", message.id);
    return dialog;
  }

  const deletedMessage = (what: string, { cleanupPending }: Deletion) =>
    `${what} deleted.${cleanupPending ? " Some stored files could not be removed yet; cleanup will be retried automatically." : ""}`;

  /** Says what deleting does; a service from before the recycle bin deletes at once. */
  const deletionEffect = ({ title, binDays }: Album) => binDays
    ? `will be moved to the recycle bin of "${title}" and can be restored for ${binDays} days.`
    : `will be permanently deleted from "${title}" for all members. This cannot be undone.`;

  const download = createAlbumDownload({ load: loadDetails, openDialog });
  /** Shows a page of an album again after one of its settings changed. */
  function showSwitched(albumId: string): void {
    if (!active || (view.name !== "details" && view.name !== "faces") || view.albumId !== albumId) return;
    render();
    content.querySelector<HTMLElement>("h1")?.focus();
  }
  const albumSearch = createAlbumSearchSetting({
    search: store.photoSearch, isAdmin, openDialog, onSwitched: showSwitched,
    announce: (message) => { if (active) announce(message); },
  });
  const recognition = createRecognitionPages({
    store, albums: () => memberAlbums(), isAdmin, mayTag: mayEdit, openDialog, load: thumbnails.add,
    announce: (message, isError) => { if (active) announce(message, isError); },
    onOpen: (albumId) => navigate({ name: "faces", albumId }),
    onSwitched: showSwitched,
  });
  /** Whether these photos are still selected, and no others. They can be fewer than the chosen ones, as some may be gone. */
  function isSelection(photos: readonly Photo[], chosen: readonly string[]): boolean {
    const wanted = new Set(chosen);
    return photos.every(({ id }) => selection.ids.has(id)) && [...selection.ids].every((id) => wanted.has(id));
  }
  /** The visit of a page whose selection is loading. */
  let loadingSelection: number | undefined;
  /** The complete photos of a selection, unless somebody goes on to something else or changes it before they are there. */
  async function loadSelection(albumId: string, photoIds: readonly string[]): Promise<readonly Photo[] | undefined> {
    if (loadingSelection === navigation) return undefined;
    const current = loadingSelection = navigation;
    const isHere = () => active && current === navigation && !container.querySelector("dialog[open]");
    const loading = "Loading the details of the selected photos…";
    const announcing = window.setTimeout(() => { if (isHere()) announce(loading, false, true); }, 300);
    try {
      const photos = await loadDetails(albumId, photoIds);
      if (!isHere()) return undefined;
      if (!photos.length) announce("The selected photos are no longer in the album.");
      return isSelection(photos, photoIds) ? photos : undefined;
    } catch (reason) {
      if (isHere()) announce(reason instanceof Error ? reason.message : "The details of the selected photos could not be loaded.", true);
      return undefined;
    } finally {
      window.clearTimeout(announcing);
      if (status.textContent === loading) announce("");
      if (loadingSelection === current) loadingSelection = undefined;
    }
  }
  const bulk = createBulkActions({
    store,
    load: loadSelection,
    openDialog,
    announce: (message, isError) => { if (active) announce(message, isError); },
    async onFinished(albumId, left, outdated) {
      if (outdated) {
        try {
          await store.loadAlbum?.(albumId);
        } catch {
          // The page keeps what it knows; the next visit loads the album again.
        }
      }
      if (!active) return;
      if (selection.albumId === albumId) {
        selection.active = left.length > 0;
        selection.ids.clear();
        for (const id of left) selection.ids.add(id);
      }
      if (view.name !== "album" || view.id !== albumId) return;
      render();
      if (!left.length) photoGrid?.focusStart();
    },
    deletionEffect,
    focusPage: () => { if (active) photoGrid?.focusStart(); },
  });

  function photoDeletionDialog(album: Album, photo: Photo, onDeleted: () => void): HTMLDialogElement {
    return deletionDialog("Delete photo", el("p", {}, `"${photo.name}" ${deletionEffect(album)}`), async (dialog) => {
      const result = await store.deletePhoto(album.id, photo.id);
      if (!active) return;
      // The dialog may already be closed, but the grid must still lose the photo.
      if (listsPhotosOf(album.id)) render();
      announce(album.binDays ? `"${photo.name}" moved to the recycle bin.` : deletedMessage(`"${photo.name}"`, result));
      dialog.close();
      onDeleted();
    });
  }

  function revokeUrls(photos: readonly Photo[]): void {
    for (const url of photos.flatMap((photo) => [photo.url, photo.unedited?.url ?? ""])) {
      if (photoUrls.delete(url)) URL.revokeObjectURL(url);
    }
  }

  /** Shows a page of one album again after a change, unless the person has left it. */
  function refreshPage(name: "bin" | "duplicates", albumId: string): void {
    if (view.name !== name || view.albumId !== albumId) return;
    render();
    content.querySelector<HTMLElement>("h1")?.focus();
  }

  function binPage(album: Album): Node[] {
    const photos = store.bin(album.id);
    const permanently = (label: string, message: string, deleted: readonly Photo[], what: string, action: () => Deletion | Promise<Deletion>) =>
      openDialog(deletionDialog(label, el("p", {}, message), async (dialog) => {
        const result = await action();
        revokeUrls(deleted);
        if (!active) return;
        dialog.close();
        refreshPage("bin", album.id);
        announce(deletedMessage(what, result));
      }));
    const empty = el("button", {
      type: "button", className: "button danger",
      onclick: () => permanently("Empty recycle bin",
        `${photos.length === 1 ? "The photo" : `All ${photos.length} photos`} in the recycle bin of "${album.title}" will be permanently ` +
        "deleted for all members. This cannot be undone.",
        photos, count(photos.length, "photo"), () => store.emptyBin(album.id)),
    }, "Empty recycle bin");
    return [
      backButton("Album details", { name: "details", albumId: album.id }),
      pageHeader("Recycle bin", ...(isAdmin(album) && photos.length ? [empty] : [])),
      el("p", { className: "muted album-facts" }, isAdmin(album) ? album.title : `${album.title} · Photos you added`),
      ...binView({
        photos, days: album.binDays ?? 30, load: thumbnails.add,
        onRestore: async (photo) => {
          try {
            await store.restorePhoto(album.id, photo.id);
          } catch (reason) {
            if (active) announce(`"${photo.name}" was not restored. ${reason instanceof Error ? reason.message : "Please retry."}`, true);
            return;
          }
          if (!active) return;
          refreshPage("bin", album.id);
          announce(`"${photo.name}" restored to "${album.title}".`);
        },
        onDelete: (photo) => permanently("Delete permanently",
          `"${photo.name}" will be permanently deleted for all members. This cannot be undone.`,
          [photo], `"${photo.name}"`, () => store.deletePermanently(album.id, photo.id)),
      }),
    ];
  }

  function activityPage(album: Album): Node[] {
    return activityView({
      album, activity: store.activity(album.id), load: thumbnails.add,
      loadPhotos: (photoIds) => loadDetails(album.id, photoIds),
      onOpen: (photoId) => navigateAfterViewerClose(() => {
        view = { name: "album", id: album.id, photoId };
        addToHistory(view);
        openViewer(album.id, photoId);
      }),
      onOlder: async () => {
        const page = view;
        const rows = () => content.querySelectorAll<HTMLElement>(".activity-list > li");
        const shown = rows().length;
        try {
          await store.loadActivity?.(album.id, true);
        } catch (reason) {
          if (active && view === page) announce(reason instanceof Error ? reason.message : "Older activity could not be loaded.", true);
          return;
        }
        if (!active || view !== page) return;
        render();
        (rows()[shown] ?? content.querySelector<HTMLElement>("h1"))?.focus();
      },
    });
  }

  function duplicatesPage(album: Album): Node[] {
    return [
      backButton("Album details", { name: "details", albumId: album.id }),
      pageHeader("Duplicates"),
      el("p", { className: "muted album-facts" }, album.title),
      ...duplicatesView({
        album, coverId: coverPhoto(album)?.id, kept: keptCopies, load: thumbnails.add,
        onDelete: (extras) => {
          const copies = extras.length === 1 ? "1 extra copy" : `${extras.length} extra copies`;
          openDialog(deletionDialog(extras.length === 1 ? "Delete extra copy" : "Delete extra copies", el("p", {},
            `${copies} ${deletionEffect(album)} One copy of each photo stays in the album.`), async (dialog) => {
            let done = 0;
            let failure = "";
            try {
              for (const { id } of extras) {
                await store.deletePhoto(album.id, id);
                done++;
              }
            } catch (reason) {
              failure = reason instanceof Error ? reason.message : "Please retry.";
            }
            if (!active) return;
            dialog.close();
            refreshPage("duplicates", album.id);
            const moved = `${done === 1 ? "1 extra copy" : `${done} extra copies`} ${album.binDays ? "moved to the recycle bin" : "deleted"}.`;
            announce(failure ? `${moved} ${extras.length - done} could not be deleted. ${failure}` : moved, Boolean(failure));
          }));
        },
      }),
    ];
  }

  let openingDeletion = false;
  async function confirmAlbumDeletion(albumId: string): Promise<void> {
    if (openingDeletion) return;
    openingDeletion = true;
    const current = navigation;
    const message = el("p");
    // Confirm the current count and version, not those from when the page opened.
    async function refresh(): Promise<Album | undefined> {
      await store.loadAlbum?.(albumId);
      const album = store.album(albumId);
      if (album) {
        message.textContent = `"${album.title}" and its ${count(album.photoCount ?? album.photos.length, "photo")} ` +
          `will be permanently deleted for all members${album.binDays ? ", including everything in its recycle bin" : ""}. ` +
          "This cannot be undone.";
      }
      return album;
    }
    try {
      const album = await refresh();
      if (!active || navigation !== current || !album) return;
      openDialog(deletionDialog("Delete album", message, async () => {
        const photos = [...album.photos, ...store.bin(albumId)];
        let result: Deletion;
        try {
          result = await store.deleteAlbum(albumId);
        } catch (reason) {
          if (!(reason instanceof GalleryApiError) || reason.status !== 412) throw reason;
          await refresh();
          throw new Error("This album changed. Check the photo count above before deleting it.");
        }
        uploads.removeAlbum(albumId);
        revokeUrls(photos);
        if (!active || navigation !== current) return;
        // Replace the entry, so Back does not return to the deleted album.
        const next: View = { name: "albums" };
        history.replaceState(next, "", addressOfView(next));
        await show(next);
        if (active && view === next && !status.classList.contains("is-error")) {
          announce(deletedMessage(`"${album.title}"`, result));
        }
      }));
    } catch (reason) {
      if (!active || navigation !== current) return;
      if (reason instanceof GalleryApiError && reason.noAccess) showNoAccess();
      else announce(reason instanceof Error ? reason.message : "The album could not be loaded.", true);
    } finally {
      openingDeletion = false;
    }
  }

  async function copyAlbumLink(albumId: string): Promise<void> {
    const { copied, message } = await copyLink({ albumId }, store.album(albumId)?.alias);
    if (active) announce(message, !copied);
  }

  function adjustCover(albumId: string): void {
    const album = store.album(albumId);
    if (!album || !mayEdit(album) || !store.loadCoverFraming || !store.saveCoverFraming) return;
    openDialog(coverAdjustment({
      album, featured: store.featuredAlbumId() === albumId, load: () => store.loadCoverFraming!(albumId),
      save: (basedOn, focus) => store.saveCoverFraming!(albumId, basedOn, focus),
      onSaved: () => {
        if (!active) return;
        updateShell();
        refreshAlbums();
        const image = content.querySelector<HTMLImageElement>(".album-imprint img");
        if (image && albumIdOf(view) === albumId) frameCover(image, store.album(albumId)?.coverFraming);
        announce("Cover positioning saved.");
      },
      onFailure: (message) => { if (active) announce(message, true); },
    }));
  }

  /** The title, facts and tabs shared by the pages of one album. */
  function albumHeader(album: Album, page: "album" | "faces" | "users" | "activity" | "details", ...actions: Child[]): Node[] {
    const tab = (label: string, name: typeof page, ...marks: Child[]) => {
      const button = el("button", {
        type: "button",
        onclick: () => {
          if (page !== name) navigate(name === "album" ? { name, id: album.id } : { name, albumId: album.id });
        },
      }, label, ...marks);
      if (page === name) button.setAttribute("aria-current", "page");
      return button;
    };
    const tabs = el("nav", { className: "tabs" },
      tab("Photos", "album"), ...(album.faces ? [tab("Faces", "faces")] : []), tab("People", "users"),
      ...(album.activityDays ? [tab("Activity", "activity", ...(page === "activity" ? [] : activityMark(album)))] : []),
      tab("Details", "details"));
    tabs.setAttribute("aria-label", "Album pages");
    return [
      ...albumImprint(album, album.cover ? undefined : coverPhoto(album)?.url),
      backButton("All albums", { name: "albums" }),
      pageHeader(album.title, el("div", { className: "page-actions" },
        el("button", {
          type: "button", className: "button",
          onclick: () => void copyAlbumLink(album.id),
        }, "Copy link"),
        ...featureButton(album),
        ...(mayEdit(album) && album.coverFraming && (album.coverPhotoId || album.photos.length) ? [
          el("button", { type: "button", className: "button", onclick: () => adjustCover(album.id) }, "Adjust cover"),
        ] : []),
        ...actions)),
      el("p", { className: "muted album-facts" }, joinDetails(
        albumDateLabel(album),
        album.location,
        count(album.photoCount ?? album.photos.length, "photo"),
        album.users.length === 1 ? "1 person" : `${album.users.length} people`,
        roleIn(album) ?? "",
      )),
      el("p", { className: "album-description", hidden: !album.description }, album.description),
      tabs,
    ];
  }

  function showPhotos(album: Album): void {
    const canEdit = mayEdit(album);
    const picker = el("input", {
      type: "file",
      accept: acceptedPhotos,
      multiple: true,
      hidden: true,
      onchange: () => {
        const files = [...(picker.files ?? [])];
        picker.value = "";
        addPhotos(album.id, files);
      },
    });
    const open = (photoId: string, slideshow = false) => navigateAfterViewerClose(() => {
      view = { name: "album", id: album.id, photoId };
      addToHistory(view);
      openViewer(album.id, photoId, slideshow);
    });
    const dateOf = (photo: Photo) => photoDate(photo, album);
    const periods = byPeriod(album.photos, dateOf);
    const shown = periods.flatMap(({ items }) => items);
    const search = hasSearch() && album.photos.length > 1 ? [el("button", {
      type: "button", className: "button",
      onclick: () => navigate({ name: "search", query: searchQuery({ album: album.id }) }),
    }, "Search this album")] : [];
    const overview = hasOverview() && album.photos.length ? [
      el("button", {
        type: "button", className: "button", onclick: () => navigate({ name: "map", albumId: album.id, group: "" }),
      }, "Map"),
      el("button", {
        type: "button", className: "button", onclick: () => navigate({ name: "calendar", albumId: album.id, month: "", date: "" }),
      }, "Calendar"),
    ] : [];
    const header = albumHeader(album, "album", ...search, ...overview, ...slideshowButton(periods, open), ...(shown.length ? [
      el("button", {
        type: "button", className: "button", onclick: () => void download.start(album, "", shown),
      }, "Download album"),
    ] : []), ...(canEdit ? [
      picker, el("button", { type: "button", className: "button primary", onclick: () => picker.click() }, "Add photos"),
    ] : []));
    const uploadNote = canEdit && store.persistent ? [el("p", { className: "muted upload-note" },
      "Add JPEG, PNG, WebP or HEIC photos up to 25 MB and 50 megapixels. Members can see the originals, including GPS details.")] : [];
    if (album.photos.length === 0) {
      setContent(...header, ...(canEdit ? [
        el("button", { type: "button", className: "drop-area", onclick: () => picker.click() },
          icon("upload"),
          el("strong", { className: "for-mouse" }, "Drop photos here or click to upload"),
          el("strong", { className: "for-touch" }, "Tap to upload photos"),
          el("span", {}, "This album is empty.")),
        ...uploadNote,
      ] : [el("div", { className: "empty-state" }, el("p", {}, "This album is empty."))]));
      if (canEdit) dropAlbumId = album.id;
      return;
    }
    if (selection.albumId !== album.id) {
      selection = { albumId: album.id, active: false, ids: new Set(), promptDismissed: false };
    }
    const actions: SelectionAction[] = [{
      label: "Download", icon: "download",
      run: (ids) => {
        const chosen = new Set(ids);
        const photos = shown.filter(({ id }) => chosen.has(id));
        void download.start(album, count(photos.length, "photo"), photos, (started) => {
          if (selection.albumId !== album.id || !isSelection(started, ids)) return;
          selection.active = false;
          selection.ids.clear();
          if (view.name === "album") photoGrid?.endSelection();
        });
      },
    }];
    if (canEdit) {
      // An older service has no captions and cannot move photos.
      if (album.photoList || shown.some(({ caption }) => caption !== undefined)) {
        actions.push({ label: "Edit tags", icon: "tag", run: (ids) => bulk.tag(album.id, ids) });
      }
      if (album.movePhotos) actions.push({ label: "Move", icon: "move", run: (ids) => bulk.move(album.id, ids) });
      actions.push({ label: "Delete", icon: "trash", run: (ids) => bulk.delete(album.id, ids) });
    }
    const grid = createPhotoGrid({
      photos: album.photos,
      dateOf,
      canEdit,
      actions,
      selection,
      load: thumbnails.add,
      loadDetails: (photoIds) => loadDetails(album.id, photoIds),
      prune: thumbnails.prune,
      onOpen: open,
      onChangeDate: (photoIds) => changeDates(album.id, photoIds),
      onPeriod: (key) => shell.setPeriod(key),
    });
    setContent(...header, grid.element, ...uploadNote);
    photoGrid = grid;
    if (canEdit) dropAlbumId = album.id;
  }

  /** Shows the photos from the first one, unless there is nothing to move on to. */
  function slideshowButton(
    periods: readonly { items: readonly Photo[] }[], open: (photoId: string, slideshow: boolean) => void,
  ): HTMLElement[] {
    const photos = periods.flatMap(({ items }) => items);
    return photos.length < 2 ? [] : [el("button", {
      type: "button", className: "button", onclick: () => open(photos[0].id, true),
    }, "Slideshow")];
  }

  const favoriteDate = (photo: FavoritePhoto) => photoDate(photo, store.album(photo.albumId) ?? { date: "" });

  function showFavorites(): void {
    const favorites = store.favorites();
    const open = (photoId: string, slideshow = false) => navigateAfterViewerClose(() => {
      view = { name: "favorites", photoId };
      addToHistory(view);
      openFavorite(photoId, slideshow);
    });
    const albums = new Set(favorites.map(({ albumId }) => albumId)).size;
    const header = [
      pageHeader("Favorites", el("div", { className: "page-actions" },
        ...slideshowButton(byPeriod(favorites, favoriteDate), open))),
      el("p", { className: "muted album-facts" }, joinDetails(
        ...(favorites.length ? [`${count(favorites.length, "photo")} from ${count(albums, "album")}`] : []), "Only you can see this page")),
    ];
    if (!favorites.length) {
      setContent(...header, el("p", { className: "empty-state" }, hasFavorites()
        ? "No favorites yet. Open a photo and choose the star to keep it here."
        : "This gallery service cannot keep favorites yet."));
      return;
    }
    const dates = new Map(favorites.map((photo) => [photo.id, favoriteDate(photo)]));
    const grid = createPhotoGrid({
      photos: favorites,
      dateOf: ({ id }) => dates.get(id),
      canEdit: false,
      selection: { active: false, ids: new Set(), promptDismissed: true },
      load: thumbnails.add,
      prune: thumbnails.prune,
      onOpen: open,
      onChangeDate: () => {},
      onPeriod: (key) => shell.setPeriod(key),
    });
    setContent(...header, grid.element);
    photoGrid = grid;
  }

  /** The photos of one tagged person. */
  function showPerson(album: Album): void {
    const shown = person;
    if (!shown) {
      setContent(backButton("Faces", { name: "faces", albumId: album.id }), pageHeader("Person not found"),
        el("p", { className: "empty-state" }, `${personGone} Their name may have been removed from all photos or merged with another one.`));
      return;
    }
    const photos = photosOfPerson(album);
    const dates = new Map(photos.map((photo) => [photo.id, favoriteDate(photo)]));
    const dateOf = ({ id }: Photo) => dates.get(id);
    const parts = partsOf(album, shown);
    const title = shown.connected?.name ?? shown.name;
    const albums = parts.filter(({ albumId }) => photos.some((photo) => photo.albumId === albumId)).map(({ albumTitle }) => albumTitle);
    const otherNames = parts.filter(({ name }) => !samePerson(name, title)).map(({ name, albumTitle }) => `${name} in ${albumTitle}`);
    const canConnect = Boolean(album.faces?.connect) && mayEdit(album);
    const canCorrect = Boolean(album.faces?.connect) && parts.some(({ mayChange, photoCount }) => mayChange && photoCount > 0);
    const open = (photoId: string, slideshow = false) => navigateAfterViewerClose(() => {
      view = { name: "face", albumId: album.id, personId: shown.id, photoId };
      addToHistory(view);
      openPersonPhoto(album, shown, photoId, slideshow);
    });
    const action = (label: string, onclick: () => void, danger = false) =>
      el("button", { type: "button", className: `button${danger ? " danger" : ""}`, onclick }, label);
    const header = [
      backButton("Faces", { name: "faces", albumId: album.id }),
      pageHeader(title, el("div", { className: "page-actions" },
        ...slideshowButton(byPeriod(photos, dateOf), open),
        ...(isAdmin(album) ? [action("Rename", () => openDialog(renamePerson(album, shown)))] : []),
        ...(isAdmin(album) || canConnect ? [action("Merge", () => void askAboutPerson(album, shown.id, mergePerson))] : []),
        ...(canConnect ? [action("Connect with another album", () => void connectPerson(album, shown))] : []),
        ...(canConnect && parts.length > 1 && parts.every(({ mayChange }) => mayChange)
          ? [action("Not the same person", () => openDialog(separatePerson(album, shown)))] : []),
        ...(isAdmin(album) ? [action("Delete", () => void askAboutPerson(album, shown.id, deletePerson), true)] : []))),
      el("p", { className: "muted album-facts" }, joinDetails(photoTotal(photos.length),
        albums.length > 3 ? count(albums.length, "album") : albums.join(", ") || album.title,
        otherNames.length ? `Also ${otherNames.join(", ")}` : "")),
    ];
    if (!photos.length) {
      setContent(...header, el("p", { className: "empty-state" }, "All photos of this person are in the recycle bin."));
      return;
    }
    const grid = createPhotoGrid({
      photos,
      dateOf,
      canEdit: false,
      byYear: true,
      actions: canCorrect ? [
        { label: "This is someone else", icon: "person", run: (ids) => void correctPerson(album, shown, ids) },
        { label: "Remove from this person", icon: "close", run: (ids) => openDialog(removePerson(album, shown, ids)) },
      ] : [],
      selection: personSelection,
      load: thumbnails.add,
      loadDetails: (photoIds) => loadPersonDetails(album, shown, photoIds),
      prune: thumbnails.prune,
      onOpen: open,
      onChangeDate: () => {},
      onPeriod: (key) => shell.setPeriod(key),
    });
    setContent(...header, grid.element);
    photoGrid = grid;
  }

  /** The photos of a person can be in several albums. */
  async function loadPersonDetails(album: Album, of: PersonPhotos, photoIds: readonly string[]): Promise<void> {
    try {
      await Promise.all(partsOf(album, of).map((part) =>
        store.loadPhotos(part.albumId, part.photoIds.filter((id) => photoIds.includes(id)))));
    } finally {
      if (active) showDetails();
    }
  }

  const isPersonPage = (personId: string) => active && view.name === "face" && view.personId === personId;

  function renamePerson(album: Album, { id, name }: PersonPhotos): HTMLDialogElement {
    const dialog = renameDialog(name, album.faces!.nameLength, async (changed) => {
      const renamed = await store.faces.rename(album.id, id, changed);
      recognition.forget();
      // The answer does not say who is connected.
      const shown = album.faces?.connect ? await store.faces.person(album.id, id).catch(() => renamed) : renamed;
      if (!isPersonPage(id)) return;
      person = shown;
      render();
      dialog.close();
      content.querySelector<HTMLElement>("h1")?.focus();
      announce(`“${name}” is now called “${renamed.name}”.`);
    });
    return dialog;
  }

  let askingAboutPerson = false;
  /** Opens a question that has to say how many photos are affected at this moment. */
  async function askAboutPerson(
    album: Album, personId: string, question: (album: Album, person: PersonPhotos, others: readonly Person[]) => HTMLDialogElement | undefined,
  ): Promise<void> {
    if (askingAboutPerson) return;
    askingAboutPerson = true;
    const current = navigation;
    try {
      const [found, everybody] = await Promise.all([store.faces.person(album.id, personId), store.faces.people(album.id)]);
      if (current !== navigation || !isPersonPage(personId)) return;
      const dialog = question(album, found, everybody.filter(({ id }) => id !== personId));
      if (dialog) openDialog(dialog);
      else announce("There is nobody else in the photos of this album.");
    } catch (reason) {
      if (current !== navigation || !isPersonPage(personId)) return;
      if (reason instanceof Error && reason.message === personGone) void show(view);
      else announce(reason instanceof Error ? reason.message : "The person could not be loaded.", true);
    } finally {
      askingAboutPerson = false;
    }
  }

  /** The person of this page is gone, so another page takes its place. */
  async function replacePerson(personId: string, dialog: HTMLDialogElement, next: View, message: string): Promise<void> {
    dialog.close();
    if (!isPersonPage(personId)) return;
    history.replaceState(next, "", addressOfView(next));
    await show(next);
    if (active && view === next) announce(message);
  }

  function mergePerson(album: Album, merged: PersonPhotos, others: readonly Person[]): HTMLDialogElement | undefined {
    if (!others.length) return undefined;
    const dialog = mergeDialog({
      person: merged, others, photos: album.photos, withBin: Boolean(album.binDays), load: thumbnails.add,
      merge: async (into) => {
        await store.faces.merge(album.id, merged.id, into.id);
        recognition.forget();
        await replacePerson(merged.id, dialog, { name: "face", albumId: album.id, personId: into.id }, `“${merged.name}” is now “${into.name}”.`);
      },
    });
    return dialog;
  }

  /** Shows the page of a person again after a change that affects all of it. */
  const reloadPerson = (album: Album, personId: string, dialog: HTMLDialogElement, message: string): Promise<void> => {
    recognition.forget();
    return replacePerson(personId, dialog, { name: "face", albumId: album.id, personId }, message);
  };

  /** Asks who of another album is the same human. */
  async function connectPerson(album: Album, { id, name }: PersonPhotos): Promise<void> {
    if (askingAboutPerson) return;
    askingAboutPerson = true;
    const current = navigation;
    const isHere = () => current === navigation && isPersonPage(id);
    try {
      const offers = await store.faces.offers(album.id, id);
      if (!isHere()) return;
      if (!offers.length) {
        announce("There is nobody to connect with in the other albums where you are a Contributor or an Admin.");
        return;
      }
      const places = offers.flatMap(({ albumId, face }) => face ? [{ albumId, photoId: face.photoId }] : []);
      const chunks = Array.from({ length: Math.ceil(places.length / 50) }, (_, index) => places.slice(50 * index, 50 * index + 50));
      // The faces only help to choose.
      const photos = await Promise.all(chunks.map((chunk) => store.openPhotos(chunk).catch(() => [])));
      if (!isHere()) return;
      const dialog = connectDialog({
        name, albumTitle: album.title, offers, photos: photos.flat(), load: thumbnails.add,
        connect: async (other) => {
          await store.faces.join(album.id, id, other);
          await reloadPerson(album, id, dialog, `“${name}” is now connected with “${other.name}” in ${other.albums.join(", ")}.`);
        },
      });
      openDialog(dialog);
    } catch (reason) {
      if (isHere()) announce(reason instanceof Error ? reason.message : "The people of your other albums could not be loaded.", true);
    } finally {
      askingAboutPerson = false;
    }
  }

  function separatePerson(album: Album, shown: PersonPhotos): HTMLDialogElement {
    const dialog = separateDialog({
      people: partsOf(album, shown),
      imageOf: ({ albumId, face }) => faceImage(store.album(albumId)?.photos.find(({ id }) => id === face?.photoId), face?.area, thumbnails.add),
      separate: async ({ albumId, id, name, albumTitle }) => {
        await store.faces.separate(albumId, id);
        await reloadPerson(album, shown.id, dialog, `“${name}” in “${albumTitle}” is no longer connected.`);
      },
    });
    return dialog;
  }

  /** Takes a person off photos, or gives their faces to somebody else, one album after the other. */
  async function changePhotos(
    album: Album, shown: PersonPhotos, photoIds: readonly string[], dialog: HTMLDialogElement, to?: NewName,
  ): Promise<void> {
    const changed = new Set<string>();
    const skipped = new Map<string, number>();
    const skip = (reason: string, total = 1) => { skipped.set(reason, (skipped.get(reason) ?? 0) + total); };
    const parts = partsOf(album, shown);
    let failure: unknown;
    for (const { albumId, id, albumTitle, mayChange, photoIds: own } of parts) {
      const wanted = photoIds.filter((photoId) => own.includes(photoId));
      if (wanted.length && !mayChange) {
        skip(`you can't change people in “${albumTitle}”`, wanted.length);
        continue;
      }
      // In their own album, the chosen person needs no connection.
      const target = to?.join?.albumId === albumId ? { name: to.name } : to;
      for (let index = 0; index < wanted.length; index += correctionLimit) {
        try {
          for (const { photoId, status, reason } of await store.faces.correct(albumId, id, wanted.slice(index, index + correctionLimit), target)) {
            if (status === "changed") changed.add(photoId);
            else skip(reasonsNotChanged[reason ?? ""] ?? "not possible");
          }
        } catch (reason) {
          failure ??= reason;
          skip((reason instanceof Error ? reason.message : "Please retry").replace(/\.$/, ""), wanted.length - index);
          break;
        }
      }
    }
    // The question stays open, so that it can be answered again.
    if (!changed.size && failure) throw failure;
    const title = shown.connected?.name ?? shown.name;
    const message = [
      ...(changed.size ? [to ? `“${to.name}” replaced “${title}” in ${photoTotal(changed.size)}.`
        : `“${title}” was removed from ${photoTotal(changed.size)}.`] : []),
      ...[...skipped].map(([reason, total]) => `${photoTotal(total)} not changed: ${reason}.`),
    ].join(" ");
    recognition.forget();
    personSelection = { personId: shown.id, active: false, ids: new Set(), promptDismissed: true };
    // Somebody without photos is gone, but the same human may have a page in another album.
    const next = parts.find((part) => part.photoIds.some((photoId) => !changed.has(photoId)));
    await replacePerson(shown.id, dialog,
      next ? { name: "face", albumId: next.albumId, personId: next.id } : { name: "faces", albumId: album.id }, message);
  }

  async function correctPerson(album: Album, shown: PersonPhotos, photoIds: readonly string[]): Promise<void> {
    if (askingAboutPerson) return;
    askingAboutPerson = true;
    const current = navigation;
    const affected = partsOf(album, shown).filter((part) => part.mayChange && part.photoIds.some((id) => photoIds.includes(id)));
    try {
      const people = await Promise.all(affected.map(({ albumId }) => store.faces.people(albumId).catch(() => [])));
      if (current !== navigation || !isPersonPage(shown.id)) return;
      const names = people.flatMap((all, index) => all.filter(({ id }) => id !== affected[index].id).map(({ name }) => name));
      const offers = Promise.all(affected.map(({ albumId }) => store.faces.offers(albumId))).then((all) =>
        [...new Map(all.flat().map((offer): [string, Offer] => [`${offer.albumId}/${offer.personId}`, offer])).values()]);
      const dialog = correctDialog({
        name: shown.connected?.name ?? shown.name, total: photoIds.length, nameLength: album.faces!.nameLength,
        known: names.filter((name, index) => names.findIndex((other) => samePerson(other, name)) === index), offers,
        save: (to) => changePhotos(album, shown, photoIds, dialog, to),
      });
      openDialog(dialog);
    } finally {
      askingAboutPerson = false;
    }
  }

  function removePerson(album: Album, shown: PersonPhotos, photoIds: readonly string[]): HTMLDialogElement {
    const dialog = removeFromPhotosDialog(shown.connected?.name ?? shown.name, photoIds.length,
      () => changePhotos(album, shown, photoIds, dialog));
    return dialog;
  }

  const deletePerson = (album: Album, deleted: PersonPhotos): HTMLDialogElement =>
    deletionDialog("Delete person", el("p", {}, removalEffect(deleted, Boolean(album.binDays))), async (dialog) => {
      await store.faces.remove(album.id, deleted.id);
      recognition.forget();
      await replacePerson(deleted.id, dialog, { name: "faces", albumId: album.id }, `“${deleted.name}” was removed from the photos.`);
    });

  /** Shows a person's page again after people were tagged in the photo that was open. */
  async function refreshPerson(photoId: string): Promise<void> {
    const current = navigation;
    try {
      await loadFaces(view);
    } catch (reason) {
      if (active && current === navigation) announce(reason instanceof Error ? reason.message : "The person could not be loaded.", true);
      return;
    }
    if (!active || current !== navigation || container.querySelector("dialog")) return;
    render();
    focusPhoto(photoButton(photoId));
  }

  function showSearch({ query, photoId, isGuess }: Extract<View, { name: "search" }>): void {
    if (!hasSearch()) {
      setContent(pageHeader("Search"),
        el("p", { className: "empty-state" }, "This gallery service cannot search yet. Please try again later."));
      return;
    }
    const open = (id: string, slideshow = false, isGuess = false) => navigateAfterViewerClose(() => {
      if (view.name !== "search") return;
      view = { ...view, photoId: id, isGuess };
      addToHistory(view);
      openFound(id, slideshow, isGuess);
    });
    const page = createSearchView({
      store,
      state: searchState,
      query,
      wantedId: photoId,
      wantsGuess: isGuess,
      cover: albumCover,
      load: thumbnails.add,
      prune: thumbnails.prune,
      dateOf: favoriteDate,
      onQuery: (changed, replace) => {
        view = { name: "search", query: changed };
        if (replace) history.replaceState(view, "", addressOfView(view));
        else addToHistory(view);
      },
      onOpen: open,
      onOpenGuess: (id) => open(id, false, true),
      onWanted: openFound,
      onWantedGuess: (id) => openFound(id, false, true),
      onAlbum: (id) => navigate({ name: "album", id }),
      onPeriod: (key) => shell.setPeriod(key),
      onResults: updateShell,
    });
    setContent(pageHeader("Search", el("div", { className: "page-actions" }, page.slideshow)), ...page.nodes);
    searchPage = page;
    page.begin();
  }

  /** The map or the calendar, of one album or of all of them. */
  function showOverview(album?: Album): void {
    if (!hasOverview()) {
      setContent(pageHeader(view.name === "map" ? "Map" : "Calendar"),
        el("p", { className: "empty-state" }, "This gallery service cannot show this page yet. Please try again later."));
      return;
    }
    const options = <Query extends MapQuery | CalendarQuery>(query: Query, viewOf: (query: Query) => View): OverviewPageOptions<Query> => ({
      query,
      album: album && { title: album.title, onLeave: () => navigate({ name: "album", id: album.id }) },
      read: () => album ? [overviewOf(album)] : store.overview(),
      openPhotos: async (places) => {
        if (!album) return store.openPhotos(places);
        const photos = await store.loadPhotos(album.id, places.map(({ photoId }) => photoId));
        return photos.map((photo) => ({ ...photo, albumId: album.id, albumTitle: album.title }));
      },
      dateOf: favoriteDate,
      load: thumbnails.add,
      prune: thumbnails.prune,
      photoId: "photoId" in view ? view.photoId : undefined,
      onQuery: (changed, replace) => {
        view = viewOf(changed);
        if (replace) history.replaceState(view, "", addressOfView(view));
        else addToHistory(view);
      },
      onOpen: (photoId, slideshow = false) => navigateAfterViewerClose(() => {
        if (view.name !== "map" && view.name !== "calendar") return;
        if (view.photoId !== photoId) {
          view = { ...view, photoId };
          addToHistory(view);
        }
        overviewPage?.follow(photoId);
        openAcrossAlbums(photoId, slideshow, {
          collection: content.querySelector("h1")?.textContent ?? "",
          found: () => overviewPage?.photos() ?? [],
          viewOf: (id) => {
            overviewPage?.follow(id);
            return { ...view, photoId: id } as View;
          },
        });
      }),
      onPeriod: (key) => shell.setPeriod(key),
      onChange: updateShell,
    });
    if (view.name === "map") {
      const page = createMapPage(options<MapQuery>(view, ({ albumId, group }) => ({ name: "map", albumId, group })));
      setContent(...page.nodes);
      overviewPage = { ...page, change: (next) => { if (next.name === "map") page.change(next); } };
    } else if (view.name === "calendar") {
      const page = createCalendarPage(options<CalendarQuery>(view, ({ albumId, month, date }) => ({ name: "calendar", albumId, month, date })));
      setContent(...page.nodes);
      overviewPage = { ...page, change: (next) => { if (next.name === "calendar") page.change(next); } };
    }
    overviewPage?.begin();
  }

  /** Asks for one date for all given photos. */
  function changeDates(albumId: string, photoIds: readonly string[], onSaved?: () => void): void {
    const album = store.album(albumId);
    const photos = album?.photos.filter(({ id }) => photoIds.includes(id)) ?? [];
    if (!album || !photos.length) return;
    const known = new Set(photos.map((photo) => {
      const best = photoDate(photo, album);
      return best && ["assigned", "captured", "album"].includes(best.source) ? best.value.slice(0, 10) : "";
    }));
    const dialog = dateDialog({
      title: photos.length === 1 ? "When was this taken?" : `When were these ${photos.length} photos taken?`,
      initial: known.size === 1 ? [...known][0] : "",
      clearable: photos.some(({ date }) => date),
      save: async (date) => {
        await store.setPhotoDate(albumId, photos.map(({ id }) => id), date);
        if (!active) return;
        if (!onSaved) {
          selection.active = false;
          selection.ids.clear();
        }
        if (listsPhotosOf(albumId)) render();
        dialog.close();
        announce(`${date ? "Date saved" : "Automatic date restored"} for ${count(photos.length, "photo")}.`);
        if (onSaved) onSaved();
        else photoGrid?.focusStart();
      },
    });
    openDialog(dialog);
  }

  function detailsView(album: Album): Node[] {
    const link = (title: string, text: string, label: string, name: "bin" | "duplicates") => el("section", { className: "link-section" },
      el("h2", {}, title),
      el("p", { className: "muted" }, text),
      el("button", { type: "button", className: "button", onclick: () => navigate({ name, albumId: album.id }) }, label));
    const estimate = albumDateLabel(album);
    const facts: [string, string][] = [
      ["Date", album.date || !estimate ? estimate || "Not set" : `${estimate}, estimated from its photos or files`],
      ["Location", album.location || "Not set"],
      ["Description", album.description || "Not set"],
      ...(album.createdAt ? [["Created", formatDate(localDay(album.createdAt))] as [string, string]] : []),
    ];
    return [
      el("section", {},
        el("div", { className: "section-header" },
          el("h2", {}, "Details"),
          ...(mayEdit(album) ? [el("button", {
            type: "button", className: "button", onclick: () => openDialog(albumDialog(store.album(album.id))),
          }, "Edit details")] : [])),
        el("dl", { className: "facts" },
          ...facts.flatMap(([term, value]) => [el("dt", {}, term), el("dd", {}, value)]))),
      ...(mayEdit(album) ? [
        ...(album.binDays ? [link("Recycle bin", isAdmin(album)
          ? `Deleted photos can be restored for ${album.binDays} days.`
          : `Photos you added can be restored for ${album.binDays} days after they are deleted.`, "Open recycle bin", "bin")] : []),
        link("Duplicates", "Find photos that were added more than once.", "Find duplicates", "duplicates"),
      ] : []),
      ...recognition.details(album),
      ...albumSearch.details(album),
      ...(isAdmin(album) ? [el("section", { className: "danger-section" },
        el("h2", {}, "Delete this album"),
        el("p", { className: "muted" },
          `Removes the album${album.binDays ? ", its recycle bin" : ""} and all its photos for every member. This cannot be undone.`),
        el("button", {
          type: "button", className: "button danger", onclick: () => void confirmAlbumDeletion(album.id),
        }, "Delete album"))] : []),
    ];
  }

  const openFavorite = (photoId: string, slideshow = false) => openAcrossAlbums(photoId, slideshow, {
    collection: "Your favorites",
    found: () => store.favorites(),
    viewOf: (id) => ({ name: "favorites", photoId: id }),
  });

  const openFound = (photoId: string, slideshow = false, isGuess = false) => openAcrossAlbums(photoId, slideshow, {
    collection: isGuess ? "Photos that may match" : "Search results",
    keepsOrder: isGuess,
    found: () => (isGuess ? searchPage?.guesses() : searchPage?.photos()) ?? [],
    viewOf: (id) => {
      if (!isGuess) searchPage?.follow(id);
      return view.name === "search" ? { ...view, photoId: id } : view;
    },
  });

  /** Opens a photo of a person's page. Among photos of several albums, it can be changed only in its album. */
  function openPersonPhoto(album: Album, shown: PersonPhotos, photoId: string, slideshow = false): void {
    if (photosOfPerson(album, shown).every(({ albumId }) => albumId === album.id)) {
      openViewer(album.id, photoId, slideshow, shown);
      return;
    }
    const name = shown.connected?.name ?? shown.name;
    facesChanged = false;
    openAcrossAlbums(photoId, slideshow, {
      collection: `Photos of ${name}`,
      person: name,
      found: () => photosOfPerson(album, shown),
      loadDetails: (photoIds) => loadPersonDetails(album, shown, photoIds),
      viewOf: (id) => ({ name: "face", albumId: album.id, personId: shown.id, photoId: id }),
    });
  }

  /** Opens a photo of a page that shows photos of several albums. */
  function openAcrossAlbums(photoId: string, slideshow: boolean, {
    collection, person: name = "", keepsOrder = false, found, loadDetails: complete, viewOf,
  }: {
    collection: string;
    /** Shows the photos in the order given, not by date. */
    keepsOrder?: boolean;
    /** Whom all the photos show. */
    person?: string;
    found: () => readonly FavoritePhoto[];
    /** Completes the photos that `found` returns. */
    loadDetails?: (photoIds: readonly string[]) => Promise<unknown>;
    viewOf: (photoId: string) => View;
  }): void {
    let photos: readonly FavoritePhoto[] = [];
    /** A photo that loses its star stays until the viewer closes, so that the star can be set again. */
    const current = () => {
      const latest = found();
      // Their details arrive later, or they turn out to be gone.
      if (photos.some(({ details }) => details)) {
        const newest = new Map(latest.map((photo) => [photo.id, photo]));
        photos = photos.flatMap((photo) => photo.details ? newest.get(photo.id) ?? [] : photo);
      }
      const known = new Set(photos.map(({ id }) => id));
      const added = latest.filter(({ id }) => !known.has(id));
      if (added.length) {
        const all = [...photos, ...added];
        photos = keepsOrder ? all : byPeriod(all, favoriteDate).flatMap(({ items }) => items);
      }
      return photos;
    };
    const shown = (id: string) => current().find((photo) => photo.id === id);
    if (!shown(photoId)) return;
    const viewer = createPhotoViewer({
      photos: current,
      loadDetails: complete,
      photoId,
      collection,
      albumTitle: ({ id }) => joinDetails(name, shown(id)?.albumTitle ?? ""),
      dateOf: ({ id }) => {
        const photo = shown(id);
        return photo && favoriteDate(photo);
      },
      coverId: () => undefined,
      onFavorite: async ({ id }, favorite) => {
        const photo = shown(id);
        if (!photo) return;
        await store.setFavorite(photo.albumId, id, favorite);
        photos = photos.map((candidate) => candidate.id === id ? { ...candidate, favorite } : candidate);
        searchPage?.markFavorite(id, favorite);
        overviewPage?.markFavorite(id, favorite);
        if (name) photoGrid?.markFavorite(id, favorite);
      },
      onOpenAlbum: ({ id }) => {
        const photo = shown(id);
        if (!photo) return;
        // Closing the photo then leads to its album.
        const album: View = { name: "album", id: photo.albumId };
        addToHistory(album);
        navigate({ ...album, photoId: id });
      },
      onShow: (id) => {
        view = viewOf(id);
        history.replaceState(view, "", addressOfView(view));
      },
      onCopyLink: async (id) => (await copyLink({ albumId: shown(id)?.albumId ?? "", photoId: id })).message,
      onClose: () => { if (openedViewer === viewer) history.back(); },
    });
    showViewer(viewer, photoId, slideshow);
  }

  /** Shows the photos of an album, or only those of somebody who is tagged there. */
  function openViewer(albumId: string, photoId: string, slideshow = false, of?: PersonPhotos): void {
    const wanted = of && new Set(of.photoIds);
    let sortedAlbum: Album | undefined;
    let sorted: readonly Photo[] = [];
    // The same order as the page behind it. A photo that loses the person stays until the viewer closes.
    const photos = () => {
      const album = store.album(albumId);
      // Every change makes another album of it.
      if (album !== sortedAlbum) {
        sortedAlbum = album;
        const listed = album?.photos.filter(({ id }) => !wanted || wanted.has(id)) ?? [];
        sorted = album ? byPeriod(listed, (photo) => photoDate(photo, album)).flatMap(({ items }) => items) : [];
      }
      return sorted;
    };
    if (!photos().some((photo) => photo.id === photoId)) {
      return;
    }
    const canEdit = mayEdit(store.album(albumId));
    const responseOptions = store.album(albumId)?.responses;
    const faceOptions = store.album(albumId)?.faces;
    const finder = recognition.finder(store.album(albumId));
    facesChanged = false;
    const viewer = createPhotoViewer({
      photos,
      isPartial: () => isPartial && (store.album(albumId)?.photoCount ?? 0) > 1,
      loadDetails: (photoIds) => loadDetails(albumId, photoIds),
      collection: of && `Photos of ${of.connected?.name ?? of.name}`,
      albumTitle: () => joinDetails(of?.connected?.name ?? of?.name ?? "", store.album(albumId)?.title ?? ""),
      dateOf: (photo) => {
        const album = store.album(albumId);
        return album && photoDate(photo, album);
      },
      onEditDate: canEdit ? (photo, onSaved) => changeDates(albumId, [photo.id], onSaved) : undefined,
      privacyNote: store.persistent ? "Album members can see the original and its GPS details." : undefined,
      faces: faceOptions && createFacePanel({
        options: faceOptions,
        faces: store.faces,
        finder,
        albumId,
        mayTag: canEdit,
        onOpenPerson: (personId) => {
          if (personId === of?.id) viewer.dialog.close();
          else navigate({ name: "face", albumId, personId });
        },
        onChange: () => { facesChanged = true; },
      }),
      responses: responseOptions && createResponsesPanel({
        options: responseOptions,
        responses: store.responses,
        albumId,
        drafts: commentDrafts,
        onChange: (changedId) => {
          const photo = store.album(albumId)?.photos.find(({ id }) => id === changedId);
          if (photo) photoGrid?.showResponses(photo);
        },
        confirmDeletion: (message, remove, onDeleted) => openDialog(
          deletionDialog("Delete comment", el("p", {}, message), async (dialog) => {
            await remove();
            dialog.close();
            onDeleted();
          })),
      }),
      photoId,
      coverId: () => coverPhoto(store.album(albumId))?.id,
      onAdjustCover: canEdit && store.album(albumId)?.coverFraming ? () => adjustCover(albumId) : undefined,
      onSetCover: canEdit ? async (chosenId) => {
        try {
          await store.setCover(albumId, chosenId);
        } catch (reason) {
          if (active && !viewer.dialog.isConnected) {
            announce(`The album cover was not changed. ${reason instanceof Error ? reason.message : "Please retry."}`, true);
          }
          throw reason;
        }
      } : undefined,
      onFavorite: async ({ id }, favorite) => {
        await store.setFavorite(albumId, id, favorite);
        photoGrid?.markFavorite(id, favorite);
      },
      knownTags: () => tagsOf(store.album(albumId)?.photos ?? []),
      onDescribe: async ({ id }, description, version) => store.describePhoto(albumId, id, description, version),
      ...edits.of(albumId),
      onShow: (shownId) => {
        view = of ? { name: "face", albumId, personId: of.id, photoId: shownId } : { name: "album", id: albumId, photoId: shownId };
        history.replaceState(view, "", addressOfView(view));
      },
      onCopyLink: async (shownId) => (await copyLink({ albumId, photoId: shownId })).message,
      onDelete: (photo, onDeleted) => {
        const album = store.album(albumId);
        if (album) openDialog(photoDeletionDialog(album, photo, onDeleted));
      },
      // Opening added a history entry, so closing goes back over it.
      onClose: () => { if (openedViewer === viewer) history.back(); },
    });
    showViewer(viewer, photoId, slideshow);
  }

  async function refreshUploads(id: string) {
    if (!active || view.name !== "album" || view.id !== id) return;
    const current = navigation;
    try {
      await store.loadAlbum?.(id);
      if (!active || navigation !== current) return;
      isPartial = false;
      const hadFocus = document.activeElement?.matches(".drop-area, .gallery-content .button.primary");
      render();
      openedViewer?.refresh();
      if (hadFocus) content.querySelector<HTMLElement>(".drop-area, .button.primary")?.focus();
    } catch (error) {
      if (!active || navigation !== current) return;
      if (error instanceof GalleryApiError && error.noAccess) {
        closeDialogs();
        showNoAccess();
        return;
      }
      forgetInaccessible(id, error);
      announce(error instanceof Error ? error.message : "Reload the album.", true);
    }
  }

  function addPhotos(albumId: string, files: readonly File[]): void {
    const album = store.album(albumId);
    if (!files.length || !album) return;
    announce("");
    uploads.add(album, files);
  }

  /** Shows what was added, and then asks about the duplicates. */
  async function finishUploads({ albumId, items }: UploadSelection): Promise<void> {
    if (!active) return;
    if (!store.uploadPhoto) showAdditions();
    else if (items.some(({ attempted }) => attempted)) await refreshUploads(albumId);
    offerReview();
  }

  /** Asks on the page of the album, unless that would interrupt something. The upload panel offers it on every page. */
  function offerReview(): void {
    if (!active || openAlbumTitle() === undefined || selection.active || document.activeElement?.matches("input[type='search']")) return;
    const next = uploads.reviews().find(({ albumId }) => albumId === dropAlbumId);
    if (next) reviewDuplicates(next);
  }

  function reviewDuplicates({ albumId, items }: UploadSelection): void {
    const duplicates = items.filter(({ stage }) => stage === "duplicate");
    openDialog(duplicateFilesDialog({
      albumTitle: store.album(albumId)?.title ?? "",
      total: items.length,
      duplicates: duplicates.flatMap(({ name, match }) => match ? [{ name, match }] : []),
      onChoice: (choice) => { void settleDuplicates(albumId, duplicates, choice); },
    }));
  }

  async function settleDuplicates(albumId: string, duplicates: readonly UploadItem[], choice: DuplicateChoice): Promise<void> {
    if (choice === "upload") {
      uploads.uploadAnyway(duplicates);
      offerReview();
      return;
    }
    // This is decided, even if a photo then cannot be restored.
    uploads.skip(duplicates);
    /** By photo, because several of the files can be identical to the same one. */
    const binned = new Map<string, { name: string; copies: UploadItem[] }>();
    for (const item of choice === "restore" ? duplicates : []) {
      if (!item.match || !("photo" in item.match) || !item.match.photo.inBin) continue;
      const { id, name } = item.match.photo;
      const known = binned.get(id);
      if (known) known.copies.push(item);
      else binned.set(id, { name, copies: [item] });
    }
    const messages: string[] = [];
    let failed = false;
    let skipped = duplicates.length;
    for (const [id, { name, copies }] of binned) {
      skipped -= copies.length;
      try {
        await store.restorePhoto(albumId, id);
        uploads.skip(copies, "Restored from the recycle bin");
        messages.push(`"${name}" restored from the recycle bin.`);
      } catch (reason) {
        failed = true;
        messages.push(`"${name}" was not restored. ${reason instanceof Error ? reason.message : "Please retry."}`);
      }
    }
    if (skipped) messages.push(`${count(skipped, "duplicate")} skipped.`);
    if (!active) return;
    announce(messages.join(" "), failed);
    if (binned.size) await refreshUploads(albumId);
    offerReview();
  }

  /** The demo keeps photos in the browser, so it takes only what the browser can show. */
  async function addToDemo({ albumId, position, digest }: UploadItem, file: File): Promise<void> {
    const url = URL.createObjectURL(file);
    photoUrls.add(url);
    if (!file.type.startsWith("image/") || !await canDisplay(url)) {
      URL.revokeObjectURL(url);
      photoUrls.delete(url);
      additions.rejected.push(file.name);
      throw new Error("This browser cannot show it as an image.");
    }
    const metadata = await readMetadata(file).catch(() => []);
    store.addPhotos!(albumId, [{
      name: file.name, url, file, digest,
      captured: metadata.find(([label]) => label === "Date taken")?.[1],
      camera: metadata.find(([label]) => label === "Camera")?.[1],
      location: coordinatesFrom(metadata.find(([label]) => label === "Location")?.[1]),
      fileDate: new Date(file.lastModified).toISOString(),
      uploadedAt: new Date().toISOString(),
    }], position.batch);
    additions.accepted++;
  }

  function showAdditions(): void {
    const { accepted, rejected } = additions;
    if (!accepted && !rejected.length) return;
    additions = { accepted: 0, rejected: [] };
    // Leave the people page alone: re-rendering would discard a half-filled form.
    if (view.name !== "users") {
      const focusedAction = content.contains(document.activeElement);
      render();
      if (focusedAction) {
        content.querySelector<HTMLElement>(".button.primary")?.focus();
      }
    }
    announce([
      ...(accepted ? [`${count(accepted, "photo")} added.`] : []),
      ...(rejected.length ? [`Not added because this browser cannot show them as images: ${rejected.join(", ")}.`] : []),
    ].join(" "), rejected.length > 0);
  }

  function roleSelect(selected: Role): HTMLSelectElement {
    const select = el(
      "select",
      {},
      ...roles.map((role) => el("option", { value: role }, role)),
    );
    select.value = selected;
    return select;
  }

  function usersView(album: Album): Node[] {
    const canManage = !store.persistent || album.role === "Admin";
    const name = el("input", { type: "text", autocomplete: "off" });
    const email = el("input", { type: "email", autocomplete: "off" });
    const role = roleSelect("Reader");
    const error = el("p", { className: "form-error" });
    error.setAttribute("role", "alert");
    const list = el("ul", { className: "user-list" });
    const renderList = () =>
      list.replaceChildren(...(store.album(album.id)?.users ?? []).map(userRow));

    function userRow(user: User): HTMLElement {
      const isSelf = user.isSelf ?? user.id === store.currentUser.id;
      const details = el(
        "div",
        { className: "user-details" },
        el("strong", {}, isSelf ? `${user.name} (you)` : user.name),
        ...(nameOf(user) ? [el("span", { className: "muted" }, user.email)] : []),
        ...(user.pending ? [el("span", { className: "invited" }, el("strong", {}, "Invited"),
          user.addedAt ? ` on ${formatDate(localDay(user.addedAt))}` : "")] : []),
      );
      if (isSelf || !canManage) {
        return el("li", {}, details, el("span", {}, user.role));
      }

      const select = roleSelect(user.role);
      select.setAttribute("aria-label", `Role for ${user.name}`);
      select.onchange = async () => {
        const previousRole = store.album(album.id)?.users.find((candidate) => candidate.id === user.id)?.role ?? user.role;
        select.disabled = true;
        try {
          await store.setRole(album.id, user.id, select.value as Role);
          if (active && list.isConnected) announce(`${user.name} is now ${select.value}.`);
        } catch (reason) {
          select.value = previousRole;
          if (active && list.isConnected) announce(reason instanceof Error ? reason.message : "The role could not be changed.", true);
        } finally {
          select.disabled = false;
        }
      };
      const remove = el(
        "button",
        {
          type: "button",
          className: "button",
          onclick: async () => {
            remove.disabled = true;
            try {
              await store.removeUser(album.id, user.id);
              if (!active || !list.isConnected) return;
              renderList();
              announce(user.pending ? `Invitation for ${user.name} cancelled.` : `${user.name} removed.`);
              content.querySelector<HTMLElement>("h1")?.focus();
            } catch (reason) {
              if (active && list.isConnected) announce(reason instanceof Error ? reason.message : user.pending ? "The invitation could not be cancelled." : "The user could not be removed.", true);
            } finally {
              remove.disabled = false;
            }
          },
        },
        user.pending ? "Cancel invitation" : "Remove",
      );
      remove.setAttribute("aria-label", user.pending ? `Cancel invitation for ${user.name}` : `Remove ${user.name}`);
      if (!user.pending) return el("li", {}, details, select, remove);
      const copy = el("button", {
        type: "button", className: "button",
        onclick: async () => {
          const current = store.album(album.id) ?? album;
          const { copied, message } = await copyInvitation([current], user);
          if (active && list.isConnected) announce(message, !copied);
        },
      }, "Copy message");
      copy.setAttribute("aria-label", `Copy message for ${user.name}`);
      return el("li", {}, details, select, copy, remove);
    }

    const managed = canManage ? store.albums().filter((candidate) => !store.persistent || candidate.role === "Admin") : [];
    const several = el("button", {
      type: "button", className: "button",
      onclick: () => openInviteDialog({
        store, albums: managed, albumId: album.id, openDialog, announce,
        draft: { name: name.value, email: email.value, role: role.value as Role },
        onAdded: () => {
          if (!active || !form.isConnected) return;
          name.value = "";
          email.value = "";
          role.value = "Reader";
          renderList();
        },
      }),
    }, "Add to several albums…");
    const form = el(
      "form",
      {
        className: "user-form",
        noValidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          const submit = form.querySelector<HTMLButtonElement>('[type="submit"]')!;
          if (submit.disabled) return;
          submit.disabled = true;
          await submitForm(error, { name, email }, async () => {
            const known = memberWith(store.album(album.id)?.users ?? [], email.value);
            const isSelf = known && (known.isSelf ?? known.id === store.currentUser.id);
            if (known && !isSelf && known.role !== role.value &&
              !await confirmRoleChange(known, role.value as Role, album.title, openDialog)) {
              role.focus();
              return;
            }
            const user = await store.addUser(album.id, {
              name: name.value,
              email: email.value,
              role: role.value as Role,
            });
            if (!active || !form.isConnected) return;
            name.value = "";
            email.value = "";
            role.value = "Reader";
            renderList();
            announce(user.previousRole ? user.previousRole === user.role
              ? `${user.name} already had this role. The new name was saved.`
              : `${user.name} is now ${user.role} instead of ${user.previousRole}.` : user.pending
              ? `${user.name} added. Galleb sends no email: copy the message and send it yourself.` : `${user.name} added.`);
            email.focus();
          });
          submit.disabled = false;
        },
      },
      field("Email", email),
      field("Name (optional)", name),
      field("Role", role),
      el("div", { className: "user-form-actions" },
        el("button", { type: "submit", className: "button primary" }, "Give access"),
        ...(managed.length > 1 ? [several] : [])),
      error,
    );

    renderList();
    return [
      ...(canManage ? [el("section", {},
        el("h2", {}, "Add a person"),
        el("p", { className: "muted" },
          "They get access after signing in with this email address. " +
          "Galleb sends no email and creates no account: copy the message next to their name and send it yourself."),
        form)] : []),
      el("section", {},
        el("h2", {}, "People with access"),
        list,
        el("dl", { className: "facts role-help" },
          ...(store.album(album.id)?.users.some(({ pending }) => pending) ? [
            el("dt", {}, "Invited"), el("dd", {}, "Has access, but has not signed in to Galleb since being added.")] : []),
          ...[...roles].reverse().flatMap((value) => [el("dt", {}, value), el("dd", {}, roleHelp[value])]))),
    ];
  }

  function onPopState(): void {
    const pending = afterViewerClose;
    afterViewerClose = undefined;
    const next = viewHere(addressOfView);
    // The viewer opens over the photos or over the activity, unless a change has replaced that page.
    const behind = content.querySelector(".activity-list") ? "activity" : "album";
    const samePage = view.name === "album" ? next.name === behind && albumIdOf(next) === view.id
      : view.name === "face" ? next.name === "face" && next.personId === view.personId
      : view.name === "favorites" ? next.name === "favorites"
      : (view.name === "search" || isOverview(view)) && addressOfView(next) === addressOfView(view);
    const closedPhotoId =
      container.querySelector("dialog.viewer") !== null && samePage && "photoId" in view && !("photoId" in next && next.photoId)
        ? view.photoId
        : undefined;
    if (!closedPhotoId) {
      openedViewer?.finishClose();
      openedViewer = undefined;
      if (searchPage && next.name === "search" && !next.photoId && !("photoId" in view && view.photoId)) {
        view = next;
        searchPage.change(next.query);
      } else if (overviewPage && next.name === view.name && isOverview(next) && albumIdOf(next) === albumIdOf(view) &&
        !("photoId" in next && next.photoId) && !container.querySelector("dialog")) {
        view = next;
        overviewPage.change(next);
      } else void show(next, true);
      return;
    }
    // Only the viewer closed: keep the page as it was, including scrolling.
    const wasGuess = view.name === "search" && view.isGuess;
    view = next;
    openedViewer?.beginClose();
    closeDialogs();
    // Unless a photo is no longer one of the favorites shown there.
    if (next.name === "favorites" && store.favorites().length !== (photoGrid?.total ?? 0)) {
      // The page may have its scroll bar back, and with it the rows and the place from before the viewer.
      photoGrid?.layOut();
      render();
    }
    searchPage?.refresh();
    leftPhotoId = closedPhotoId;
    const button = photoButton(closedPhotoId, wasGuess);
    focusPhoto(button);
    const top = button?.getBoundingClientRect().top ?? 0;
    // After Back and Forward, the browser returns to the page's old place after this event, which can be far from this photo.
    requestAnimationFrame(() => {
      history.scrollRestoration = "auto";
      if (button && document.activeElement === button) {
        window.scrollBy({ top: button.getBoundingClientRect().top - top, behavior: "instant" });
      }
    });
    openedViewer?.finishClose(thumbnailOf(closedPhotoId, wasGuess));
    openedViewer = undefined;
    if (next.name === "face" && facesChanged) void refreshPerson(closedPhotoId);
    pending?.();
  }

  const notice = el("p", { className: "session-notice", hidden: true },
    "Demo: everything you add stays in this browser tab and is lost when you refresh or log out.");

  const leave = (next: () => void): void => {
    active = false;
    store.dispose?.();
    window.clearTimeout(clearStatus);
    download.cancel();
    recognition.clear();
    closeDialogs();
    setContent();
    thumbnails.clear();
    sidebarThumbnails.clear();
    shell.dispose();
    uploads.clear();
    dropUpload.dispose();
    pasteUpload.dispose();
    window.removeEventListener("popstate", onPopState);
    history.replaceState(null, "");
    photoUrls.forEach((url) => URL.revokeObjectURL(url));
    healthPosition.append(healthIndicator);
    container.replaceChildren();
    next();
  };
  const logOut = (): void => leave(onLogout);

  const main = el("div", { className: "gallery-main" }, notice,
    el("div", { className: "gallery-notices" }, status, uploads.panel, ...download.elements, ...recognition.elements), content, ...uploads.elements);
  const openAlbumTitle = () => container.querySelector("dialog[open]") ? undefined : store.album(dropAlbumId)?.title;
  const dropUpload = createDropUpload({
    target: main,
    albumTitle: openAlbumTitle,
    onDrop: (files, hasFolder) => {
      addPhotos(dropAlbumId, files);
      if (hasFolder) announce("Folders cannot be added. Drop the photos inside them instead.", true);
    },
  });
  const pasteUpload = createPasteUpload({
    isOpen: () => openAlbumTitle() !== undefined,
    accept: acceptedPhotos,
    onPaste: (files, hasFolder) => {
      addPhotos(dropAlbumId, files);
      if (hasFolder) announce("Folders cannot be added. Copy the photos inside them instead.", true);
    },
    onUnsupported: () => announce("Nothing was added, because the clipboard has no photo in a supported format.", true),
  });
  const shell = createShell(container, {
    main,
    foot: [profileButton, healthIndicator],
    accessButton,
    storageButton,
    settingsButton,
    cover: sidebarCover,
    onAlbums: () => navigate({ name: "albums" }),
    onSearch: () => navigate({ name: "search", query: searchQuery() }),
    onFavorites: () => navigate({ name: "favorites" }),
    onMap: () => navigate({ name: "map", albumId: "", group: "" }),
    onCalendar: () => navigate({ name: "calendar", albumId: "", month: "", date: "" }),
    onAlbum: (id) => navigate({ name: "album", id }),
    onPeriod: openPeriod,
  });
  container.replaceChildren(...shell.elements, main);

  // History entries let the browser's Back button move between views instead of
  // leaving the page, which would discard the session.
  const opened = viewHere(addressOfView);
  if (albumIdOf(opened) || opened.name === "alias" || opened.name === "favorites" || opened.name === "search" || opened.name === "settings" || opened.name === "access" || isOverview(opened)) view = opened;
  if (view.name === "album" && view.photoId && !history.state) {
    // A link to a photo opens it over its album, so closing the photo leads there.
    const album: View = { name: "album", id: view.id };
    history.replaceState(album, "", addressOfView(album));
    addToHistory(view);
  } else history.replaceState(view, "", addressOfView(view));
  window.addEventListener("popstate", onPopState);
  void show(view);
  return logOut;
}
