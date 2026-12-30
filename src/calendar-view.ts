import { el } from "./dom";
import { field } from "./forms";
import { icon } from "./icons";
import { calendarMonth, calendarMonths, localToday, monthFor, weeksOf } from "./overview";
import type { CalendarQuery, OverviewPhoto } from "./overview";
import { countBadge, counted, createOpenedPhotos, createOverviewHeader, createOverviewReader } from "./overview-page";
import type { OverviewPage, OverviewPageOptions } from "./overview-page";
import { byPeriod, formatDate } from "./photo-dates";
import { listThumbnail } from "./thumbnails";

/** 1 for Monday to 7 for Sunday, as usual where the person is. */
function firstWeekday(): number {
  try {
    const locale = new Intl.Locale(navigator.language) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number };
    };
    return (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1;
  } catch {
    return 1;
  }
}

/** What to call the photos of a date, which can also be a month or year. */
export const dateTitle = (date: string): string =>
  date.length === 10 ? formatDate(date) : `${formatDate(date)}, ${date.length === 7 ? "day" : "month"} not known`;

/** The timeline as a calendar: each day leads to its photos. */
export function createCalendarPage(options: OverviewPageOptions<CalendarQuery>): OverviewPage<CalendarQuery> {
  const { album, load, prune, onQuery, onPeriod, onChange } = options;
  const firstDay = firstWeekday();
  let query = options.query;
  let shownDate = "";
  let shownMonth = "";
  let months: readonly string[] = [];

  const header = createOverviewHeader();
  const reader = createOverviewReader(options.read, () => { months = calendarMonths(reader.photos()); update(); onChange(); });
  const opened = createOpenedPhotos({ ...options, onChange: () => {} });

  const heading = el("h2", { id: "calendar-month" });
  heading.setAttribute("aria-live", "polite");
  const step = (direction: "previous" | "next", label: string) => {
    const button = el("button", {
      type: "button", className: "button calendar-step",
      onclick: () => { if (button.dataset.month) goTo(button.dataset.month); },
    }, icon(direction));
    return { button, label };
  };
  const steps = [step("previous", "Earlier"), step("next", "Later")] as const;
  const choice = el("select", { onchange: () => goTo(choice.value) });
  const calendar = el("table", { className: "calendar" });
  calendar.setAttribute("aria-labelledby", heading.id);
  const others = el("ul", { className: "calendar-others" });
  const nothing = el("p", { className: "empty-state", hidden: true }, "There are no photos yet.");
  const controls = el("div", { className: "calendar-controls" }, steps[0].button, heading, steps[1].button, field("Go to month", choice));
  const overview = el("div", {}, controls, calendar, others, nothing);

  const dayNames = weeksOf("2024-01", firstDay)[1].map((day) => new Date(`${day}T12:00:00Z`));
  const dayName = (day: Date, weekday: "short" | "long") => day.toLocaleDateString(undefined, { timeZone: "UTC", weekday });
  const headRow = el("tr", {}, ...dayNames.map((day) => {
    const cell = el("th", { scope: "col", abbr: dayName(day, "long") }, dayName(day, "short"));
    return cell;
  }));

  function goTo(month: string): void {
    onQuery({ ...query, month, date: "" }, !query.date);
    change({ ...query, month, date: "" });
  }

  function open(date: string): void {
    // The way back leads to the month in sight.
    onQuery({ ...query, month: shownMonth, date: "" }, true);
    onQuery({ ...query, month: shownMonth, date });
    change({ ...query, month: shownMonth, date });
  }

  function dateButton(date: string, photos: readonly OverviewPhoto[], ...text: (Node | string)[]): HTMLElement {
    const latest = photos[photos.length - 1];
    const button = el("button", { type: "button", onclick: () => open(date) }, listThumbnail(latest, load), ...text);
    button.setAttribute("aria-label", `${dateTitle(date)}, ${counted(photos.length, "photo")}`);
    button.dataset.date = date;
    return button;
  }

  function showMonth(month: string): void {
    const focused = overview.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.date : undefined;
    const { days, withoutDay, withoutMonth } = calendarMonth(reader.photos(), month);
    const today = localToday();
    shownMonth = month;
    heading.textContent = formatDate(month);
    const index = months.indexOf(month);
    const earlier = index < 0 ? months.filter((other) => other < month).pop() : months[index - 1];
    const later = index < 0 ? months.find((other) => other > month) : months[index + 1];
    for (const [{ button, label }, target] of [[steps[0], earlier], [steps[1], later]] as const) {
      button.dataset.month = target ?? "";
      button.setAttribute("aria-disabled", String(!target));
      button.setAttribute("aria-label", target ? `${label}: ${formatDate(target)}` : `Nothing ${label.toLowerCase()}`);
      button.title = target ? formatDate(target) : "";
    }
    const known = months.includes(month) ? months : [...months, month].sort();
    choice.replaceChildren(...[...known].reverse().map((value) => el("option", { value }, formatDate(value))));
    choice.value = month;
    calendar.replaceChildren(el("thead", {}, headRow), el("tbody", {}, ...weeksOf(month, firstDay).map((week) =>
      el("tr", {}, ...week.map((day) => {
        const photos = days.get(day);
        const number = day && el("span", { className: "calendar-day" }, String(Number(day.slice(8))));
        const cell = el("td", {}, ...(!number ? [] : photos ? [dateButton(day, photos, number, countBadge(photos.length))] : [number]));
        if (day === today) cell.setAttribute("aria-current", "date");
        return cell;
      })))));
    others.replaceChildren(...([[month, withoutDay], [month.slice(0, 4), withoutMonth]] as const)
      .filter(([, photos]) => photos.length).map(([date, photos]) => el("li", {}, dateButton(date, photos, el("span", {},
        el("span", {}, dateTitle(date)), el("span", { className: "muted" }, counted(photos.length, "photo")))))));
    others.hidden = !others.children.length;
    onPeriod(days.size || withoutDay.length ? month : month.slice(0, 4));
    if (focused) buttonOf(focused)?.focus({ preventScroll: true });
    prune();
  }

  const buttonOf = (date: string) => overview.querySelector<HTMLElement>(`[data-date="${CSS.escape(date)}"]`);

  function update(): void {
    const photos = reader.photos();
    if (query.date) {
      const ofDate = photos.filter(({ date }) => date === query.date);
      if (ofDate.length || !reader.isComplete()) {
        overview.hidden = true;
        opened.element.hidden = false;
        opened.show(ofDate, shownDate === query.date);
        shownDate = query.date;
        const albums = new Set(ofDate.map(({ albumId }) => albumId)).size;
        header.show({
          backTo: { label: "Calendar", run: () => goTo(query.month || monthFor(query.date, months)) },
          heading: dateTitle(query.date),
          about: !ofDate.length ? "" : `${counted(ofDate.length, "photo")} ${album ? `in ${album.title}` : `from ${counted(albums, "album")}`}`,
          buttons: [opened.slideshow],
        });
        onPeriod(query.date.slice(0, 7));
        return;
      }
      query = { ...query, month: query.month || monthFor(query.date, months), date: "" };
      onQuery(query, true);
    }
    if (shownDate) opened.show([], false);
    shownDate = "";
    opened.element.hidden = true;
    overview.hidden = false;
    header.show({
      backTo: album && { label: album.title, run: album.onLeave },
      heading: "Calendar",
      about: photos.length ? `${counted(photos.length, "photo")}${album ? ""
        : ` from ${counted(new Set(photos.map(({ albumId }) => albumId)).size, "album")}`}` : "",
    });
    const month = query.month || months[months.length - 1];
    controls.hidden = calendar.hidden = !month || !photos.length;
    nothing.hidden = photos.length > 0 || !reader.isComplete();
    if (month && photos.length) showMonth(month);
    else others.hidden = true;
  }

  function change(next: CalendarQuery): void {
    const left = query.date;
    const isStep = !left && !next.date;
    query = next;
    update();
    onChange();
    // Going from month to month keeps the focus on its control.
    if (isStep) return;
    const button = !query.date && buttonOf(left);
    if (button) return button.focus();
    window.scrollTo(0, 0);
    header.title.focus();
  }

  update();
  return {
    nodes: [...header.nodes, reader.element, overview, opened.element],
    begin: () => void reader.run(),
    change,
    photos: opened.photos,
    follow: opened.follow,
    markFavorite: opened.markFavorite,
    buttonOf: opened.buttonOf,
    timeline: () => byPeriod(reader.photos(), ({ date }) => date ? { value: date, source: "captured" } : undefined, true)
      .map(({ key, items }) => ({ key, total: items.length })),
    jump(key) {
      if (!key) return false;
      goTo(monthFor(key, months));
      return true;
    },
    dispose() {
      reader.stop();
      opened.dispose();
    },
  };
}