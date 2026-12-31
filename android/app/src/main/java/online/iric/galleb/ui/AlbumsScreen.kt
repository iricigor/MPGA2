package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import java.time.LocalDate
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Period
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.ui.theme.palette

private val TILES = GridCells.Adaptive(150.dp)
private val TILE_GAP = 16.dp

@Composable
fun AlbumsScreen(
    gallery: GalleryViewModel,
    header: Header,
    menu: MenuState,
    onOpen: (Album) -> Unit,
    onSearch: () -> Unit,
    onDay: (date: String) -> Unit,
) {
    val albums by gallery.listing.collectAsStateWithLifecycle()
    val search by gallery.search.state.collectAsStateWithLifecycle()
    var creating by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    val views = gallery.views
    val view = views.albumsView
    val resources = LocalResources.current
    val arranged = remember(albums.data, query, views.albumSort, resources) {
        arrangeAlbums(albums.data.orEmpty(), query, views.albumSort, resources::albumDateLabel)
    }
    val grid = rememberLazyGridState()
    var askedMonth by remember { mutableStateOf<ShownMonth?>(null) }
    fun showMonth(key: String?, periods: List<Period<OwnAlbum>>) {
        askedMonth = ShownMonth(key)
        grid.showMonth(key, periods)
    }
    if (view == AlbumsView.Timeline) menu.Follow { grid.shownMonth(askedMonth, arranged.periods::monthAt) }
    LifecycleStartEffect(gallery) {
        gallery.albums.refresh()
        onStopOrDispose { }
    }
    val jump = menu.jump
    LaunchedEffect(jump, albums.data == null) {
        val data = albums.data
        if (jump == null || data == null) return@LaunchedEffect
        query = ""
        views.albumsView = AlbumsView.Timeline
        showMonth(jump.key, arrangeAlbums(data, "", views.albumSort, resources::albumDateLabel).periods)
        menu.jump = null
    }
    val canCreate = albums.data != null && gallery.api.canCreateAlbums
    GalleryPage(
        onRefresh = {
            if (gallery.views.showsOnThisDay) gallery.overview.recall(LocalDate.now(), isAsked = true)
            gallery.albums.refresh()
        },
        columns = if (view == AlbumsView.List) GridCells.Fixed(1) else TILES,
        columnGap = TILE_GAP,
        state = grid,
        isLoaded = albums.data != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            GreetingText(gallery.greeting.at(), header.account.firstName, Modifier.padding(top = 8.dp))
            Row(Modifier.fillMaxWidth().heightIn(min = 64.dp), Arrangement.spacedBy(12.dp), Alignment.CenterVertically) {
                PageTitle(stringResource(R.string.albums_title), Modifier.weight(1f))
                if (canCreate && albums.data?.isNotEmpty() == true) {
                    ActionButton(stringResource(R.string.create_album), onClick = { creating = true })
                }
            }
            MutationMessage(gallery.mutations)
            UploadStatus(gallery)
            albums.problem?.let { ProblemMessage(it, onRetry = { gallery.albums.refresh() }, header.onSignOut) }
            OnThisDay(gallery, onDay)
            when {
                albums.data == null -> if (albums.problem == null) EmptyBox(stringResource(R.string.loading_gallery))
                albums.data?.isEmpty() == true -> EmptyState(
                    stringResource(if (canCreate) R.string.albums_empty_admin else R.string.albums_empty_member),
                    title = stringResource(R.string.albums_empty),
                ) {
                    if (canCreate) {
                        ActionButton(stringResource(R.string.create_first_album), onClick = { creating = true }, isPrimary = true)
                    }
                }
                else -> {
                    Toolbar(views, arranged.periods, onJump = { showMonth(it, arranged.periods) }) {
                        if (search.isAvailable) {
                            SearchOpener(stringResource(R.string.search_field), onSearch, Modifier.weight(1f))
                        } else {
                            SearchField(query, { query = it }, stringResource(R.string.search_albums), Modifier.weight(1f))
                        }
                    }
                    if (arranged.own.isEmpty() && arranged.closed.isEmpty()) {
                        EmptyState(stringResource(R.string.nothing_matches, query.trim())) {
                            ActionButton(stringResource(R.string.clear_search), onClick = { query = "" })
                        }
                    }
                }
            }
        },
    ) { width ->
        val starts = LocalDensity.current.tileStarts(width)
        val open = { album: OwnAlbum -> onOpen(album.album) }
        {
            when (view) {
                AlbumsView.List -> items(arranged.own, key = { it.album.id }) {
                    AlbumRow(it, gallery.images, albums.attempt, { open(it) }, Modifier.animateItem())
                }
                AlbumsView.Grid -> items(arranged.own, key = { it.album.id }) {
                    AlbumTile(it, gallery.images, albums.attempt, { open(it) }, Modifier.animateItem())
                }
                AlbumsView.Timeline -> timeline(arranged.periods, starts, isNarrow = width < 480.dp, gallery.images, albums.attempt, open)
            }
            if (arranged.closed.isNotEmpty()) {
                item(key = "closed", span = { GridItemSpan(maxLineSpan) }) {
                    Heading(stringResource(R.string.albums_closed), 17.sp, Modifier.animateItem().padding(top = 28.dp, bottom = 4.dp))
                }
                items(arranged.closed, key = { it.id }, span = { GridItemSpan(maxLineSpan) }) { album ->
                    Column(
                        Modifier
                            .animateItem()
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(role = Role.Button) { onOpen(album) }
                            .padding(vertical = 10.dp),
                    ) {
                        Text(album.title, fontWeight = FontWeight.SemiBold)
                        MutedText(stringResource(R.string.album_not_member))
                    }
                }
            }
        }
    }
    UploadReviews(gallery, albumId = null)
    if (creating) AlbumEditor(null, gallery.mutations, onClose = { creating = false }) { input, close ->
        var created: Album? = null
        gallery.mutations.run(onSuccess = { close(); created?.let(onOpen) }) {
            created = gallery.api.createAlbum(input)
            false
        }
    }
}

/** @param search begins the first row. */
@Composable
private fun Toolbar(
    views: ViewSettings,
    periods: List<Period<OwnAlbum>>,
    onJump: (String?) -> Unit,
    search: @Composable RowScope.() -> Unit,
) {
    val resources = LocalResources.current
    Row(Modifier.fillMaxWidth(), Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        search()
        Segments(
            listOf(
                Option(AlbumsView.List, stringResource(R.string.view_list), R.drawable.view_list),
                Option(AlbumsView.Grid, stringResource(R.string.view_grid), R.drawable.view_grid),
                Option(AlbumsView.Timeline, stringResource(R.string.timeline), R.drawable.view_timeline),
            ),
            views.albumsView,
            onSelect = { views.albumsView = it },
        )
    }
    // Months have no order by name.
    val sorts = listOf(
        Option(AlbumSort.Newest, stringResource(R.string.sort_newest)),
        Option(AlbumSort.Oldest, stringResource(R.string.sort_oldest)),
        Option(AlbumSort.Name, stringResource(R.string.sort_name)),
    ).filter { views.albumsView != AlbumsView.Timeline || it.value != AlbumSort.Name }
    val sort = sorts.find { it.value == views.albumSort } ?: sorts.first()
    Row(Modifier.fillMaxWidth().padding(bottom = 4.dp), Arrangement.SpaceBetween) {
        Dropdown(sort.label, sorts, { views.albumSort = it }, selected = sort.value)
        if (views.albumsView == AlbumsView.Timeline && periods.size > 1) {
            Dropdown(stringResource(R.string.jump_to_date), periods.map { Option(it.key, resources.periodLabel(it.key)) }, onJump)
        }
    }
}

/** Each month is a heading with its albums, below the top of the page. */
private fun LazyGridState.showMonth(key: String?, periods: List<Period<OwnAlbum>>) {
    val before = periods.takeWhile { it.key != key }
    if (before.size < periods.size) requestScrollToItem(1 + before.sumOf { 1 + it.items.size })
}

/** @param item the position in the grid. */
private fun List<Period<OwnAlbum>>.monthAt(item: Int): ShownMonth? {
    var end = 1
    return find { period ->
        end += 1 + period.items.size
        item in 1..<end
    }?.let { ShownMonth(it.key) }
}

/** How far each column of tiles is from the first one, in pixels, on a page of this [width]. */
private fun Density.tileStarts(width: Dp): List<Int> {
    val gap = TILE_GAP.roundToPx()
    val sizes = with(TILES) { calculateCrossAxisCellSizes(width.roundToPx(), gap) }
    return sizes.runningFold(0) { start, size -> start + size + gap }.dropLast(1)
}

/**
 * A line runs along the albums, except those without a date: they are no point in time.
 *
 * @param starts how far each column is from the first one, in pixels.
 * @param isNarrow whether two albums fit next to each other at most.
 */
private fun LazyGridScope.timeline(
    periods: List<Period<OwnAlbum>>,
    starts: List<Int>,
    isNarrow: Boolean,
    images: ImageLoader,
    attempt: Int,
    onOpen: (OwnAlbum) -> Unit,
) {
    periods.forEachIndexed { index, period ->
        val isDated = period.key != null
        item(key = "month:${period.key}", span = { GridItemSpan(maxLineSpan) }) {
            Heading(
                LocalResources.current.periodLabel(period.key),
                17.sp,
                Modifier.animateItem().padding(top = 16.dp, bottom = 10.dp).then(
                    if (isDated) Modifier.timelinePoint(index == 0, periods.startsYear(index), above = 16.dp, below = 10.dp) else Modifier,
                ),
            )
        }
        val isWide = isNarrow && period.items.size == 1
        itemsIndexed(
            period.items,
            key = { _, album -> album.album.id },
            span = { _, _ -> GridItemSpan(if (isWide) maxLineSpan else 1) },
        ) { position, album ->
            val line = if (isDated) Modifier.timelineLine(starts[position % starts.size]) else Modifier
            AlbumTile(album, images, attempt, { onOpen(album) }, Modifier.animateItem().then(line), isWide)
        }
    }
}

@Composable
internal fun AlbumRow(own: OwnAlbum, images: ImageLoader, attempt: Int, onOpen: () -> Unit, modifier: Modifier) {
    Row(
        modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(vertical = 8.dp),
        Arrangement.spacedBy(14.dp),
        Alignment.CenterVertically,
    ) {
        Cover(own, images, attempt, Modifier.size(88.dp, 66.dp), isSmall = true)
        Column(Modifier.weight(1f), Arrangement.spacedBy(2.dp)) {
            AlbumTitle(own)
            val facts = joinFacts(own.dateLabel, own.details.location)
            if (facts.isNotEmpty()) MutedText(facts)
            MutedText(joinFacts(photoCount(own.details.photoCount), own.details.role.label()))
        }
    }
}

/** @param isWide whether the tile fills the page, which makes its cover flatter. */
@Composable
private fun AlbumTile(
    own: OwnAlbum,
    images: ImageLoader,
    attempt: Int,
    onOpen: () -> Unit,
    modifier: Modifier,
    isWide: Boolean = false,
) {
    Column(
        modifier
            .fillMaxWidth()
            .padding(bottom = 12.dp)
            .clip(RoundedCornerShape(8.dp))
            .clickable(role = Role.Button, onClick = onOpen)
            .padding(bottom = 8.dp),
        verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Cover(own, images, attempt, Modifier.fillMaxWidth().aspectRatio(if (isWide) 16f / 9 else 4f / 3))
        AlbumTitle(own, Modifier.padding(top = 6.dp))
        val facts = joinFacts(own.dateLabel, own.details.location)
        if (facts.isNotEmpty()) MutedText(facts)
        MutedText(photoCount(own.details.photoCount))
    }
}

@Composable
private fun AlbumTitle(own: OwnAlbum, modifier: Modifier = Modifier) {
    Row(modifier, Arrangement.spacedBy(8.dp), Alignment.CenterVertically) {
        Text(own.album.title, Modifier.weight(1f, fill = false), fontWeight = FontWeight.SemiBold)
        if (own.details.newActivity) ActivityMark()
    }
}

@Composable
private fun Cover(own: OwnAlbum, images: ImageLoader, attempt: Int, modifier: Modifier, isSmall: Boolean = false) {
    val image = own.details.coverImage(own.album.id)
    Box(modifier.clip(RoundedCornerShape(8.dp)).background(palette.subtle), contentAlignment = Alignment.Center) {
        if (image != null) CroppedPhoto(image, description = null, images, attempt, isSmall)
    }
}