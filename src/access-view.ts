import { describePeople, filterPeople, groupPeople, isFiltered, loadPeople, noFilter } from "./access";
import type { AccessFilter, AlbumPeople, FailedAlbum, PersonAccess } from "./access";
import { el } from "./dom";
import { field } from "./forms";
import { albumsText } from "./invitations";
import { roles } from "./store";
import type { Album, Role, User } from "./store";

/** Who has access to the given albums. The caller supplies the page heading. */
export function accessView({ albums, state, load, onAlbum }: {
  albums: readonly Pick<Album, "id" | "title">[];
  /** Outlives the page, so that coming back from an album leads to the same people. */
  state: { filter: AccessFilter };
  load: (albumId: string) => Promise<readonly User[]>;
  onAlbum: (id: string) => void;
}): Node[] {
  let loaded: readonly AlbumPeople[] = [];
  let failed: readonly FailedAlbum[] = [];
  let people: readonly PersonAccess[] = [];
  let shownAlbums = "";

  const change = (changes: Partial<AccessFilter>) => { state.filter = { ...state.filter, ...changes }; show(); };
  const text = el("input", { type: "search", autocomplete: "off", oninput: () => change({ text: text.value }) });
  const album = el("select", { onchange: () => change({ albumId: album.value }) });
  const role = el("select", { onchange: () => change({ role: role.value as Role | "" }) },
    el("option", { value: "" }, "Any role"), ...roles.map((value) => el("option", { value }, value)));
  const invited = el("input", { type: "checkbox", onchange: () => change({ invitedOnly: invited.checked }) });
  const clear = el("button", { type: "button", className: "button", onclick: () => { text.focus(); change(noFilter); } }, "Clear filters");
  const filters = el("div", { className: "search-filters access-filters", hidden: true },
    field("Name or email", text), field("Album", album), field("Role", role),
    el("label", { className: "check-field" }, invited, "Invited only"));
  filters.setAttribute("role", "group");
  filters.setAttribute("aria-label", "Filters");

  const summary = el("p", { tabIndex: -1 });
  summary.setAttribute("role", "status");
  const problem = el("div", { className: "access-problem" });
  const list = el("ul", { className: "access-list" });
  const note = el("p", { className: "muted", hidden: true },
    "Invited people have access, but have not signed in to Galleb since being added.");

  function personRow(person: PersonAccess): HTMLElement {
    const all = people.find(({ email }) => email === person.email)?.albums.length ?? person.albums.length;
    const name = person.name || person.email;
    return el("li", {},
      el("div", { className: "user-details" },
        el("strong", {}, person.isSelf ? `${name} (you)` : name),
        ...(person.name ? [el("span", { className: "muted" }, person.email)] : []),
        ...(all > person.albums.length ? [el("span", { className: "muted" }, `Showing ${person.albums.length} of ${albumsText(all)}`)] : [])),
      el("ul", {}, ...person.albums.map((access) => el("li", {},
        el("button", { type: "button", className: "back-link", onclick: () => onAlbum(access.albumId) }, access.albumTitle),
        el("span", {}, access.role, ...(access.pending ? [" · ", el("span", { className: "invited" }, el("strong", {}, "Invited"))] : []))))));
  }

  function show(): void {
    const { filter } = state;
    if (text.value !== filter.text) text.value = filter.text;
    album.value = filter.albumId;
    role.value = filter.role;
    invited.checked = filter.invitedOnly;
    const shown = filterPeople(people, filter);
    const filtered = isFiltered(filter);
    summary.textContent = loaded.length || !failed.length
      ? describePeople(people.length, shown.length, filtered, !failed.length) : "No people could be loaded.";
    clear.hidden = !filtered;
    list.replaceChildren(...shown.map(personRow));
    note.hidden = !shown.some(({ albums: used }) => used.some(({ pending }) => pending));
  }

  function showProblem(): void {
    problem.replaceChildren(...(failed.length ? [
      el("p", { className: "is-error" }, `This list is incomplete. The people of ${albumsText(failed.length)} could not be loaded:`),
      el("ul", {}, ...failed.map(({ title, message }) => el("li", {}, el("strong", {}, title), `: ${message}`))),
      el("button", { type: "button", className: "button", onclick: () => void retry() }, "Retry"),
    ] : []));
  }

  async function run(waiting: readonly Pick<Album, "id" | "title">[]): Promise<void> {
    summary.textContent = `Loading the people of ${albumsText(waiting.length)}…`;
    const result = await loadPeople(waiting, load);
    if (!summary.isConnected) return;
    loaded = [...loaded, ...result.albums];
    failed = result.failed;
    people = groupPeople(loaded);
    if (!loaded.length && !failed.length) {
      filters.hidden = true;
      summary.textContent = "You are not a Contributor or Admin of any album.";
      list.replaceChildren();
      showProblem();
      return;
    }
    const known = [...loaded, ...failed].sort((a, b) => a.title.localeCompare(b.title));
    if (state.filter.albumId && !known.some(({ id }) => id === state.filter.albumId)) state.filter = { ...state.filter, albumId: "" };
    const next = JSON.stringify(known.map(({ id, title }) => [id, title]));
    if (next !== shownAlbums) {
      shownAlbums = next;
      album.replaceChildren(el("option", { value: "" }, "All albums"), ...known.map(({ id, title }) => el("option", { value: id }, title)));
    }
    filters.hidden = false;
    showProblem();
    show();
  }

  async function retry(): Promise<void> {
    const button = problem.querySelector("button")!;
    if (button.getAttribute("aria-disabled") === "true") return;
    button.setAttribute("aria-disabled", "true");
    await run(failed);
    // The button was replaced; whoever moved on meanwhile stays where they are.
    if (summary.isConnected && document.activeElement === document.body) (problem.querySelector("button") ?? summary).focus();
  }

  // The caller puts the page together first.
  queueMicrotask(() => void run(albums));
  return [
    el("p", { className: "muted" },
      "Everybody in the albums where you are Contributor or Admin. Open an album to see its people. Its Admins change who has access there."),
    filters,
    el("div", { className: "search-status" }, summary, clear),
    problem,
    list,
    note,
  ];
}
