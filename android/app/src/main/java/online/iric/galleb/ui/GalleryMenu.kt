package online.iric.galleb.ui

import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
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

/** What the menu and the page beside it tell each other. */
@Stable
class MenuState {
    var album by mutableStateOf<OpenAlbum?>(null)

    /** The page clears this once it shows the month. */
    var jump by mutableStateOf<Jump?>(null)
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

/** Leads to every album and month. Within an album, the months are those of its photos. */
@Composable
fun GalleryMenu(albums: List<Album>, place: MenuPlace?, open: OpenAlbum?, images: ImageLoader, actions: MenuActions) {
    val resources = LocalResources.current
    val own = remember(albums) {
        albums.filter { it.details != null }.sortedWith(compareBy(Collator.getInstance()) { it.title })
    }
    val months = remember(albums, open, resources) {
        open?.months ?: arrangeAlbums(albums, "", AlbumSort.Newest, resources::albumDateLabel).periods.counts()
    }
    var filter by remember { mutableStateOf("") }
    val years = remember(open?.id) { mutableStateMapOf<String, Boolean>() }
    val shown = own.filter { it.title.contains(filter.trim(), ignoreCase = true) }
    LazyColumn(contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp)) {
        item(key = "brand") { Brand(Modifier.padding(start = 12.dp, top = 4.dp, bottom = 16.dp)) }
        actions.onSearch?.let { onSearch ->
            item(key = "search") {
                MenuItem(stringResource(R.string.search), onSearch, icon = R.drawable.search, isSelected = place == MenuPlace.Search)
            }
        }
        item(key = "albums") {
            MenuItem(
                stringResource(R.string.menu_albums),
                actions.onAlbums,
                icon = R.drawable.view_grid,
                isSelected = place == MenuPlace.Albums,
                count = own.size,
            )
        }
        actions.onFavorites?.let { onFavorites ->
            item(key = "favorites") {
                MenuItem(stringResource(R.string.favorites), onFavorites, icon = R.drawable.star, isSelected = place == MenuPlace.Favorites)
            }
        }
        actions.onMap?.let { onMap ->
            item(key = "map") {
                MenuItem(stringResource(R.string.map), onMap, icon = R.drawable.map, isSelected = place == MenuPlace.Map)
            }
        }
        actions.onCalendar?.let { onCalendar ->
            item(key = "calendar") {
                MenuItem(stringResource(R.string.calendar), onCalendar, icon = R.drawable.calendar, isSelected = place == MenuPlace.Calendar)
            }
        }
        if (months.isNotEmpty()) {
            item(key = "timeline") { MenuHeading(stringResource(R.string.timeline)) }
            timeline(months, years, actions.onJump)
        }
        if (own.isNotEmpty()) item(key = "own") { MenuHeading(stringResource(R.string.menu_your_albums)) }
        if (own.size >= 6 && actions.onSearch == null) {
            item(key = "filter") {
                SearchField(
                    filter,
                    { filter = it },
                    stringResource(R.string.menu_filter),
                    Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp, bottom = 8.dp),
                )
            }
        }
        if (own.isNotEmpty() && shown.isEmpty()) {
            item(key = "none") { MutedText(stringResource(R.string.menu_no_match), Modifier.padding(12.dp).announced()) }
        }
        items(shown, key = { "album:${it.id}" }) { album ->
            MenuItem(
                album.title,
                { actions.onAlbum(album) },
                isSelected = place == MenuPlace.Album && album.id == open?.id,
                count = album.details?.photoCount,
                isNew = album.details?.newActivity == true,
            ) {
                Thumbnail(album.details?.coverImage(album.id), images, Modifier.size(32.dp).clip(RoundedCornerShape(4.dp)))
            }
        }
        item(key = "line") { HorizontalDivider(Modifier.padding(vertical = 12.dp), color = palette.border) }
        actions.onAccess?.let { onAccess ->
            item(key = "access") {
                MenuItem(stringResource(R.string.access_title), onAccess, isSelected = place == MenuPlace.Access)
            }
        }
        actions.onStorage?.let { onStorage ->
            item(key = "storage") {
                MenuItem(stringResource(R.string.storage_title), onStorage, isSelected = place == MenuPlace.Storage)
            }
        }
        item(key = "settings") {
            MenuItem(stringResource(R.string.settings_title), actions.onSettings, isSelected = place == MenuPlace.Settings)
        }
        item(key = "profile") {
            MenuItem(stringResource(R.string.profile_title), actions.onProfile, isSelected = place == MenuPlace.Profile)
        }
        item(key = "logout") { MenuItem(stringResource(R.string.log_out), actions.onSignOut) }
    }
}

/** @param isOpen the years that the user opened or closed. The first year is open from the start. */
private fun LazyListScope.timeline(months: List<MonthCount>, isOpen: MutableMap<String, Boolean>, onJump: (String?) -> Unit) {
    val years = months.filter { it.key != null }.groupBy { it.key.orEmpty().take(4) }
    years.entries.forEachIndexed { index, (year, inYear) ->
        val opened = isOpen[year] ?: (index == 0)
        item(key = "year:$year") {
            val state = stringResource(if (opened) R.string.menu_expanded else R.string.menu_collapsed)
            MenuItem(
                year,
                { isOpen[year] = !opened },
                Modifier.semantics { stateDescription = state },
                icon = if (opened) R.drawable.chevron_down else R.drawable.chevron_right,
                count = inYear.sumOf { it.count },
            )
        }
        if (opened) {
            items(inYear, key = { "month:${it.key}" }) { month ->
                val key = month.key.orEmpty()
                val label =
                    if (key.length == 4) stringResource(R.string.date_no_month)
                    else LocalResources.current.monthName(key.substring(5, 7).toInt())
                MenuItem(label, { onJump(month.key) }, Modifier.animateItem().padding(start = 36.dp), count = month.count)
            }
        }
    }
    months.find { it.key == null }?.let { undated ->
        item(key = "undated") {
            MenuItem(stringResource(R.string.date_none), { onJump(null) }, icon = R.drawable.calendar, count = undated.count)
        }
    }
}

@Composable
private fun MenuHeading(text: String) =
    Heading(text, 13.sp, Modifier.padding(start = 12.dp, top = 20.dp, bottom = 6.dp), color = palette.muted)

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