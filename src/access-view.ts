import { describePeople, filterPeople, groupPeople, isFiltered, loadPeople, noFilter, peopleText } from "./access";
import type { Access, AccessFilter, AlbumPeople, FailedAlbum, PersonAccess } from "./access";
import { el } from "./dom";
import { field, segmented } from "./forms";
import { albumsText } from "./invitations";
import { roles } from "./store";
import type { Album, Role, User } from "./store";

type AccessMode = "person" | "album";

/** Outlives the page, so going back from an album restores the same view and filters. */
export interface AccessViewState {
  mode: AccessMode;
  filter: AccessFilter;
}

/** Who has access to the given albums. The caller supplies the page heading. */
export function accessView({ albums, state, load, onAlbum }: {
  albums: readonly Pick<Album, "id" | "title">[];
  state: AccessViewState;
  load: (albumId: string) => Promise<readonly User[]>;
  onAlbum: (id: string) => void;
}): Node[] {
  let loaded: readonly AlbumPeople[] = [];
  let failed: readonly FailedAlbum[] = [];
  let people: readonly PersonAccess[] = [];
  let shownAlbums = "";

  const views = segmented<AccessMode>("Group access", [["person", "By person", "people"], ["album", "By album", "albums"]],
    state.mode, (mode) => { state.mode = mode; show(); });
  views.classList.add("access-view-choice");
  views.hidden = true;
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
  list.setAttribute("role", "list");
  const note = el("p", { className: "muted", hidden: true },
    "Invited means the person has access but hasn't signed in to Galleb since being added.");

  function identity(person: PersonAccess, tag: "h2" | "strong"): HTMLElement {
    const name = person.name || person.email;
    return el("div", {},
      el(tag, {}, person.isSelf ? `${name} (you)` : name),
      ...(person.name ? [el("p", { className: "muted" }, person.email)] : []));
  }

  function membership(access: Access): HTMLElement {
    return el("span", { className: "access-badges" },
      el("span", { className: "access-badge" }, access.role),
      ...(access.pending ? [el("strong", { className: "access-badge access-invited" }, "Invited")] : []));
  }

  function card(header: HTMLElement, rows: HTMLElement[]): HTMLElement {
    const members = el("ul", {}, ...rows);
    members.setAttribute("role", "list");
    return el("li", { className: "access-card" }, header, members);
  }

  function personCard(person: PersonAccess, total: number): HTMLElement {
    const count = person.albums.length;
    return card(el("div", { className: "access-card-header" },
      identity(person, "h2"),
      el("p", { className: "muted" }, count === total ? albumsText(total) : `Showing ${count} of ${albumsText(total)}`)),
    person.albums.map((access) => el("li", {},
      el("button", { type: "button", className: "back-link", onclick: () => onAlbum(access.albumId) }, access.albumTitle),
      membership(access))));
  }

  function showAlbums(shown: readonly PersonAccess[]): void {
    const members = new Map<string, HTMLElement[]>();
    for (const person of shown) {
      for (const access of person.albums) {
        const row = el("li", {}, identity(person, "strong"), membership(access));
        const rows = members.get(access.albumId);
        if (rows) rows.push(row);
        else members.set(access.albumId, [row]);
      }
    }
    list.replaceChildren(...loaded.flatMap(({ id, title, users }) => {
      const rows = members.get(id);
      if (!rows) return [];
      const open = el("button", { type: "button", className: "back-link", onclick: () => onAlbum(id) }, "Open People");
      open.setAttribute("aria-label", `Open People for ${title}`);
      return [card(el("div", { className: "access-card-header" },
        el("div", {}, el("h2", {}, title),
          el("p", { className: "muted" }, rows.length === users.length
            ? peopleText(users.length) : `Showing ${rows.length} of ${peopleText(users.length)}`)),
        open), rows)];
    }));
    if (!loaded.length) summary.textContent = "No album access could be loaded.";
    else if (!members.size) summary.textContent = failed.some(({ id }) => id === state.filter.albumId)
      ? "Access for the selected album couldn't be loaded."
      : `No albums with matching people${failed.length ? " among the albums that could be loaded" : ""}.`;
    else {
      const count = members.size === loaded.length ? albumsText(loaded.length) : `${members.size} of ${albumsText(loaded.length)}`;
      summary.textContent = `Showing access for ${count}${failed.length ? " that could be loaded" : ""}.`;
    }
  }

  function show(): void {
    const { filter } = state;
    if (text.value !== filter.text) text.value = filter.text;
    album.value = filter.albumId;
    role.value = filter.role;
    invited.checked = filter.invitedOnly;
    const shown = filterPeople(people, filter);
    const filtered = isFiltered(filter);
    if (state.mode === "album") showAlbums(shown);
    else {
      const totals = new Map(people.map(({ email, albums: used }) => [email, used.length]));
      summary.textContent = loaded.length || !failed.length
        ? describePeople(people.length, shown.length, filtered, !failed.length) : "No people could be loaded.";
      list.replaceChildren(...shown.map((person) => personCard(person, totals.get(person.email) ?? person.albums.length)));
    }
    clear.hidden = !filtered;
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
    loaded = [...loaded, ...result.albums].sort((a, b) => a.title.localeCompare(b.title));
    failed = result.failed;
    people = groupPeople(loaded);
    if (!loaded.length && !failed.length) {
      views.hidden = filters.hidden = clear.hidden = note.hidden = true;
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
    views.hidden = filters.hidden = false;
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
      "See who can open the albums where you're a Contributor or Admin. To change access, an album Admin can use its People page."),
    views,
    filters,
    el("div", { className: "search-status" }, summary, clear),
    problem,
    list,
    note,
  ];
}
