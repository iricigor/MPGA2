package online.iric.galleb.ui

import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusTarget
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.InputMode
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.layout.SubcomposeLayout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalInputModeManager
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.ImageLoader
import java.text.Collator
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.ui.theme.palette

/** A month, or a year when no month is known, and how many albums or photos it has. */
data class MonthCount(val key: String?, val count: Int)

fun <T> List<Period<T>>.counts(): List<MonthCount> = map { MonthCount(it.key, it.items.size) }

/** @property months those of its photos, in their order. */
data class OpenAlbum(val id: String, val months: List<MonthCount>)

/** The month that a page is asked to show. */
class Jump(val key: String?)

/** The month that a page shows, which the menu marks. */
data class ShownMonth(val key: String?)

/** What the menu and the page beside it tell each other. */
@Stable
class MenuState {
    var album by mutableStateOf<OpenAlbum?>(null)

    /** Tells which month the page shows, or null when it does not show photos or albums by month. */
    var month by mutableStateOf<(() -> ShownMonth?)?>(null)
        private set

    /** The page clears this once it shows the month. */
    var jump by mutableStateOf<Jump?>(null)

    /** Called by a page while it shows photos or albums by month. */
    @Composable
    fun Follow(month: () -> ShownMonth?) {
        val latest by rememberUpdatedState(month)
        DisposableEffect(this) {
            val shown = { latest() }
            this@MenuState.month = shown
            // Another page may have opened before this one was gone.
            onDispose { if (this@MenuState.month === shown) this@MenuState.month = null }
        }
    }
}

/**
 * The month at the top of a page.
 *
 * @param asked the month that the user chose last. It counts when the page ends too early to bring it to the top.
 * @param monthAt the month of an item, or null for one above the first month.
 */
fun LazyGridState.shownMonth(asked: ShownMonth?, monthAt: (item: Int) -> ShownMonth?): ShownMonth? {
    val shown = layoutInfo.visibleItemsInfo.filter { it.index >= firstVisibleItemIndex }.mapNotNull { monthAt(it.index) }
    return asked.takeIf { !canScrollForward && it in shown } ?: shown.firstOrNull()
}

enum class MenuPlace { Search, Albums, Favorites, Map, Calendar, Album, Access, Storage, Settings, Profile }

/**
 * @property onSearch null when the gallery service cannot search. The menu then has a field that filters its albums.
 * @property onFavorites null when the gallery service has no favorites.
 * @property onMap null when the gallery service cannot tell the dates and places of all photos, as for [onCalendar].
 * @property onAccess null for users who can only read.
 * @property onStorage null for users who may not see the storage.
 */
class MenuActions(
    val onSearch: (() -> Unit)?,
    val onAlbums: () -> Unit,
    val onFavorites: (() -> Unit)?,
    val onMap: (() -> Unit)?,
    val onCalendar: (() -> Unit)?,
    val onAlbum: (Album) -> Unit,
    val onJump: (key: String?) -> Unit,
    val onAccess: (() -> Unit)?,
    val onStorage: (() -> Unit)?,
    val onSettings: () -> Unit,
    val onProfile: () -> Unit,
    val onSignOut: () -> Unit,
)

/** A part of the menu that the user can fold. Only what is in it scrolls, while its title stays. */
private class MenuSection(
    @StringRes val title: Int,
    val count: Int,
    val isOpen: Boolean,
    val onToggle: () -> Unit,
    /** How many items it has, and which of them the user is looking at. */
    val size: Int,
    val current: Int,
    /** Changes when the user looks at something else, but not when the current item only moves. */
    val currentKey: Any?,
    val items: LazyListScope.() -> Unit,
)

/** With less room than this for each open section, the whole menu scrolls instead. It fits two items. */
private val MIN_SECTION_HEIGHT = 96.dp

private val MENU_PADDING = 12.dp

private enum class MenuPart { Fixed, Menu }

/**
 * Leads to every album and month. Within an album, the months are those of its photos.
 *
 * @param month the one that the page shows.
 * @param views keeps which sections are open.
 */
@Composable
fun GalleryMenu(
    albums: List<Album>,
    place: MenuPlace?,
    open: OpenAlbum?,
    month: ShownMonth?,
    views: ViewSettings,
    images: ImageLoader,
    actions: MenuActions,
) {
    val resources = LocalResources.current
    val own = remember(albums) {
        albums.filter { it.details != null }.sortedWith(compareBy(Collator.getInstance()) { it.title })
    }
    val months = remember(albums, open, resources) {
        open?.months ?: arrangeAlbums(albums, "", AlbumSort.Newest, resources::albumDateLabel).periods.counts()
    }
    var filter by remember { mutableStateOf("") }
    val hasFilter = own.size >= 6 && actions.onSearch == null
    val chosenYears = remember(open?.id) { mutableStateMapOf<String, Boolean>() }
    val rows = timelineRows(months, month, chosenYears)
    val shown = own.filter { it.title.contains(filter.trim(), ignoreCase = true) }
    val openId = open?.id.takeIf { place == MenuPlace.Album }
    val sections = buildList {
        if (months.isNotEmpty()) this += MenuSection(
            R.string.timeline,
            months.sumOf { it.count },
            views.menuTimeline,
            onToggle = { views.menuTimeline = !views.menuTimeline },
            size = rows.size,
            current = rows.indexOfFirst { it is TimelineRow.Month && it.isShown },
            currentKey = month?.let { open?.id to it },
        ) { timeline(rows, onYear = { chosenYears[it.year] = !it.isOpen }, actions.onJump) }
        if (own.isNotEmpty()) this += MenuSection(
            R.string.menu_your_albums,
            own.size,
            views.menuAlbums,
            onToggle = { views.menuAlbums = !views.menuAlbums },
            size = shown.size,
            current = shown.indexOfFirst { it.id == openId } + if (hasFilter) 1 else 0,
            currentKey = openId,
        ) {
            if (hasFilter) item(key = "filter") {
                SearchField(
                    filter,
                    { filter = it },
                    stringResource(R.string.menu_filter),
                    Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
            if (shown.isEmpty()) {
                item(key = "none") { MutedText(stringResource(R.string.menu_no_match), Modifier.padding(24.dp, 12.dp).announced()) }
            }
            ownAlbums(shown, openId, images, actions.onAlbum)
        }
    }
    val isTyping = hasFilter && WindowInsets.ime.getBottom(LocalDensity.current) > 0
    // The drawer gives its first part the focus. On a touch screen that would be the filter, which opens the keyboard.
    val isTouch = LocalInputModeManager.current.inputMode == InputMode.Touch
    val takesFocus = Modifier.focusProperties { canFocus = isTouch }.focusTarget()
    SubcomposeLayout(Modifier.fillMaxSize().testTag("menu").then(takesFocus)) { constraints ->
        // Measured but never shown, to find out how much room the sections have.
        val fixed = subcompose(MenuPart.Fixed) {
            Column(Modifier.clearAndSetSemantics { }) {
                MenuLinks(own.size, place, actions)
                sections.forEach { SectionTitle(it) }
                MenuFoot(place, actions)
            }
        }.sumOf { it.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity)).height }
        val fits = constraints.maxHeight - fixed >= MIN_SECTION_HEIGHT.roundToPx() * sections.count { it.isOpen }
        val menu = subcompose(MenuPart.Menu) {
            if (fits) {
                Column(Modifier.fillMaxSize().imePadding()) {
                    // The keyboard leaves room for the albums that the user is filtering, but not for more.
                    if (!isTyping) MenuLinks(own.size, place, actions)
                    MenuSections(if (isTyping) sections.takeLast(1) else sections, Modifier.weight(1f))
                    if (!isTyping) MenuFoot(place, actions)
                }
            } else {
                LazyColumn(Modifier.fillMaxSize().imePadding()) {
                    item(key = "links") { MenuLinks(own.size, place, actions) }
                    sections.forEach { section ->
                        item(key = section.title) { SectionTitle(section) }
                        if (section.isOpen) section.items(this)
                    }
                    item(key = "foot") { MenuFoot(place, actions) }
                }
            }
        }.map { it.measure(constraints) }
        layout(constraints.maxWidth, constraints.maxHeight) { menu.forEach { it.place(0, 0) } }
    }
}

/** The titles below each other. The open sections share the rest, where a short one leaves its room to the others. */
@Composable
private fun MenuSections(sections: List<MenuSection>, modifier: Modifier) = Layout(
    content = {
        sections.forEach { section ->
            key(section.title) {
                SectionTitle(section)
                if (section.isOpen) {
                    // The item before the current one shows that there is more above.
                    val start = maxOf(0, section.current - 1)
                    val list = rememberLazyListState(start)
                    // An album can finish opening while the menu is open.
                    LaunchedEffect(section.currentKey) {
                        val isVisible = list.layoutInfo.visibleItemsInfo.any { it.index == section.current }
                        if (section.currentKey != null && section.current >= 0 && !isVisible) list.scrollToItem(start)
                    }
                    LazyColumn(state = list, content = section.items)
                }
            }
        }
    },
    modifier,
) { measurables, constraints ->
    val left = measurables.iterator()
    val parts = sections.map { it to listOfNotNull(left.next(), if (it.isOpen) left.next() else null) }
    val wide = Constraints(constraints.maxWidth, constraints.maxWidth)
    val titles = parts.associate { (section, part) -> section to part.first().measure(wide) }
    var room = maxOf(0, constraints.maxHeight - titles.values.sumOf { it.height })
    val open = parts.filter { it.first.isOpen }.sortedBy { it.first.size }
    val lists = open.withIndex().associate { (index, part) ->
        val list = part.second.last().measure(wide.copy(maxHeight = room / (open.size - index)))
        room -= list.height
        part.first to list
    }
    layout(constraints.maxWidth, constraints.maxHeight) {
        var top = 0
        for (section in sections) {
            for (part in listOfNotNull(titles[section], lists[section])) {
                part.placeRelative(0, top)
                top += part.height
            }
        }
    }
}

@Composable
private fun SectionTitle(section: MenuSection) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(top = 2.dp)
            .background(palette.subtle)
            .clickable(role = Role.Button, onClick = section.onToggle)
            .semantics {
                heading()
                val toggle = { section.onToggle(); true }
                if (section.isOpen) collapse(action = toggle) else expand(action = toggle)
            }
            .heightIn(min = 48.dp)
            .padding(horizontal = 24.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AppSymbol(if (section.isOpen) R.drawable.chevron_down else R.drawable.chevron_right, size = 20.dp)
        Text(stringResource(section.title), Modifier.weight(1f), fontSize = 17.sp, fontWeight = FontWeight.Bold)
        Text(section.count.toString(), color = palette.muted, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
private fun MenuLinks(albumCount: Int, place: MenuPlace?, actions: MenuActions) {
    Column(Modifier.padding(start = MENU_PADDING, top = 12.dp, end = MENU_PADDING, bottom = 8.dp)) {
        Brand(Modifier.padding(start = 12.dp, bottom = 8.dp))
        actions.onSearch?.let {
            MenuItem(stringResource(R.string.search), it, icon = R.drawable.search, isSelected = place == MenuPlace.Search)
        }
        MenuItem(
            stringResource(R.string.menu_albums),
            actions.onAlbums,
            icon = R.drawable.view_grid,
            isSelected = place == MenuPlace.Albums,
            count = albumCount,
        )
        actions.onFavorites?.let {
            MenuItem(stringResource(R.string.favorites), it, icon = R.drawable.star, isSelected = place == MenuPlace.Favorites)
        }
        actions.onMap?.let {
            MenuItem(stringResource(R.string.map), it, icon = R.drawable.map, isSelected = place == MenuPlace.Map)
        }
        actions.onCalendar?.let {
            MenuItem(stringResource(R.string.calendar), it, icon = R.drawable.calendar, isSelected = place == MenuPlace.Calendar)
        }
    }
}

/** In two columns, which leaves more room for the sections. Large text needs the whole width. */
@Composable
private fun MenuFoot(place: MenuPlace?, actions: MenuActions) {
    val links = listOfNotNull(
        actions.onAccess?.let { Triple(R.string.access_title, it, MenuPlace.Access) },
        actions.onStorage?.let { Triple(R.string.storage_title, it, MenuPlace.Storage) },
        Triple(R.string.settings_title, actions.onSettings, MenuPlace.Settings),
        Triple(R.string.profile_title, actions.onProfile, MenuPlace.Profile),
        Triple(R.string.log_out, actions.onSignOut, null),
    )
    val columns = if (LocalDensity.current.fontScale > 1.3f) 1 else 2
    HorizontalDivider(color = palette.border)
    Column(Modifier.padding(horizontal = MENU_PADDING, vertical = 8.dp)) {
        links.chunked(columns).forEach { line ->
            Row {
                line.forEach { (label, onClick, target) ->
                    MenuItem(stringResource(label), onClick, Modifier.weight(1f), isSelected = target != null && place == target)
                }
                if (line.size < columns) Spacer(Modifier.weight(1f))
            }
        }
    }
}

private fun LazyListScope.ownAlbums(albums: List<Album>, openId: String?, images: ImageLoader, onAlbum: (Album) -> Unit) {
    items(albums, key = { "album:${it.id}" }) { album ->
        MenuItem(
            album.title,
            { onAlbum(album) },
            Modifier.padding(horizontal = MENU_PADDING),
            isSelected = album.id == openId,
            count = album.details?.photoCount,
            isNew = album.details?.newActivity == true,
        ) {
            Thumbnail(album.details?.coverImage(album.id), images, Modifier.size(32.dp).clip(RoundedCornerShape(4.dp)))
        }
    }
}

sealed interface TimelineRow {
    data class Year(val year: String, val count: Int, val isOpen: Boolean) : TimelineRow

    /** @property isShown whether the page shows this month. */
    data class Month(val month: MonthCount, val isShown: Boolean) : TimelineRow
}

/**
 * The years with the months of the open ones, and last what has no date.
 *
 * @param chosen the years that the user opened or closed. Otherwise the year of the [shown] month is open, or the first.
 */
fun timelineRows(months: List<MonthCount>, shown: ShownMonth?, chosen: Map<String, Boolean>): List<TimelineRow> {
    val years = months.filter { it.key != null }.groupBy { it.key.orEmpty().take(4) }
    val current = shown?.key?.take(4)?.takeIf { it in years } ?: years.keys.firstOrNull()
    fun row(month: MonthCount) = TimelineRow.Month(month, isShown = shown != null && shown.key == month.key)
    return years.flatMap { (year, inYear) ->
        val isOpen = chosen[year] ?: (year == current)
        listOf(TimelineRow.Year(year, inYear.sumOf { it.count }, isOpen)) + if (isOpen) inYear.map(::row) else emptyList()
    } + months.filter { it.key == null }.map(::row)
}

private fun LazyListScope.timeline(rows: List<TimelineRow>, onYear: (TimelineRow.Year) -> Unit, onJump: (String?) -> Unit) {
    items(
        rows,
        key = { row ->
            when (row) {
                is TimelineRow.Year -> "year:${row.year}"
                is TimelineRow.Month -> "month:${row.month.key}"
            }
        },
    ) { row ->
        val modifier = Modifier.padding(horizontal = MENU_PADDING)
        when (row) {
            is TimelineRow.Year -> {
                val state = stringResource(if (row.isOpen) R.string.menu_expanded else R.string.menu_collapsed)
                MenuItem(
                    row.year,
                    { onYear(row) },
                    modifier.semantics { stateDescription = state },
                    icon = if (row.isOpen) R.drawable.chevron_down else R.drawable.chevron_right,
                    count = row.count,
                )
            }
            is TimelineRow.Month -> {
                val key = row.month.key
                val label = when {
                    key == null -> stringResource(R.string.date_none)
                    key.length == 4 -> stringResource(R.string.date_no_month)
                    else -> LocalResources.current.monthName(key.substring(5, 7).toInt())
                }
                MenuItem(
                    label,
                    { onJump(key) },
                    if (key == null) modifier else Modifier.animateItem().then(modifier).padding(start = 36.dp),
                    icon = if (key == null) R.drawable.calendar else null,
                    isSelected = row.isShown,
                    count = row.month.count,
                )
            }
        }
    }
}

@Composable
private fun MenuItem(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    @DrawableRes icon: Int? = null,
    isSelected: Boolean = false,
    count: Int? = null,
    isNew: Boolean = false,
    image: (@Composable () -> Unit)? = null,
) {
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(if (isSelected) palette.accent.copy(alpha = 0.16f) else Color.Transparent)
            .selectable(isSelected, role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp)
            .padding(horizontal = 12.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) AppSymbol(icon, size = 20.dp)
        image?.invoke()
        Text(
            label,
            Modifier.weight(1f),
            fontSize = 15.sp,
            fontWeight = if (isSelected) FontWeight.SemiBold else null,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
        if (isNew) ActivityMark()
        if (count != null) Text(count.toString(), color = palette.muted, fontSize = 13.sp)
    }
}