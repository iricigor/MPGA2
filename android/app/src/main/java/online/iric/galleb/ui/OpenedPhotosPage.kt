package online.iric.galleb.ui

import android.content.res.Resources
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.grid.LazyGridScope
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.OverviewPhoto
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.photoDate

/** Reads the photos of the map or calendar while its page is on the screen. */
@Composable
internal fun overviewState(overview: OverviewViewModel, gallery: GalleryViewModel): OverviewState {
    val state by overview.reader.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(overview) {
        overview.reader.start()
        // The albums tell the dates of photos that have none.
        if (gallery.albums.state.value.data == null) gallery.albums.refresh()
        onStopOrDispose { }
    }
    // Without any album left the whole gallery is closed, which only the list of albums finds out.
    val hasNoAccess = state.problem == Problem.NoAccess
    LaunchedEffect(hasNoAccess) { if (hasNoAccess) gallery.albums.refresh() }
    return state
}

/** @return the title of the album that the page shows, or null for all albums. */
@Composable
internal fun overviewAlbum(overview: OverviewViewModel, gallery: GalleryViewModel, state: OverviewState): String? {
    val albums by gallery.listing.collectAsStateWithLifecycle()
    if (overview.albumId == null) return null
    return albums.data?.find { it.id == overview.albumId }?.title ?: state.photos.firstOrNull()?.albumTitle
        ?: stringResource(R.string.overview_album)
}

/** Leads back to the album, or to all of them. */
@Composable
internal fun OverviewBack(album: String?, onBack: () -> Unit) =
    LinkButton(if (album == null) stringResource(R.string.all_albums) else stringResource(R.string.back_to_page, album), onBack)

/** Tells how far the reading is, or why it stopped. The photos known so far stay. */
@Composable
internal fun OverviewProgress(state: OverviewState, onRetry: () -> Unit, onSignOut: () -> Unit) {
    val problem = state.problem
    when {
        problem != null -> {
            MutedText(stringResource(R.string.overview_problem), Modifier.padding(top = 8.dp))
            ProblemMessage(problem, onRetry, onSignOut)
        }
        // The photos on the screen are only looked through again.
        !state.isRunning || state.isComplete -> { }
        state.photos.isEmpty() -> MutedText(stringResource(R.string.overview_reading), Modifier.padding(top = 8.dp).announced())
        else -> MutedText(stringResource(R.string.overview_reading_so_far, photoCount(state.photos.size)), Modifier.padding(top = 8.dp))
    }
}

/** A place or date with its photos. */
@Composable
internal fun OverviewRow(photo: OverviewPhoto, title: String, facts: String, images: ImageLoader, onClick: () -> Unit) {
    val shape = RoundedCornerShape(8.dp)
    Row(
        Modifier.fillMaxWidth().clip(shape).clickable(role = Role.Button, onClick = onClick).padding(vertical = 6.dp),
        Arrangement.spacedBy(12.dp),
        Alignment.CenterVertically,
    ) {
        Thumbnail(PhotoImage(photo.albumId, photo.id, PhotoVariant.Thumbnail), images, Modifier.size(64.dp).clip(shape))
        Column(Modifier.weight(1f)) {
            Text(title, fontWeight = FontWeight.SemiBold)
            MutedText(facts)
        }
    }
}

/** From the first to the last date, which are shown as months unless there is only one. */
internal fun Resources.dateRange(photos: List<OverviewPhoto>): String? {
    val dates = photos.map { it.date }.filter { it.isNotEmpty() }.distinct().sorted()
    if (dates.size < 2) return dates.firstOrNull()?.let(::formatDate)
    val (from, to) = formatDate(dates.first().take(7)) to formatDate(dates.last().take(7))
    return if (from == to) from else getString(R.string.date_range, from, to)
}

internal fun Resources.albumNames(photos: List<OverviewPhoto>): String {
    val titles = photos.distinctBy { it.albumId }.map { it.albumTitle }
    return if (titles.size <= 3) titles.joinToString() else getString(R.string.albums_and_more, titles[0], titles[1], titles.size - 2)
}

/**
 * The photos of a place or day, the oldest first.
 *
 * @param reading how far the reading of all photos is, which [photos] are a part of.
 * @param key names what is open.
 * @param photos can become more while the page is shown.
 * @param back is the name of the page that [onBack] shows.
 */
@Composable
internal fun OpenedPhotosPage(
    overview: OverviewViewModel,
    gallery: GalleryViewModel,
    header: Header,
    reading: OverviewState,
    key: String,
    photos: List<OverviewPhoto>,
    title: String,
    facts: String,
    back: String,
    onBack: () -> Unit,
    onAlbum: (albumId: String, photoId: String) -> Unit,
) {
    val opened = overview.opened
    val known by opened.state.collectAsStateWithLifecycle()
    val albums by gallery.listing.collectAsStateWithLifecycle()
    LaunchedEffect(key, photos) { opened.show(key, photos) }
    val state = if (known.key == key) known else OpenedState(key, hasMore = true, isRunning = true)
    BackHandler(onBack = onBack)
    var viewedId by rememberSaveable { mutableStateOf<String?>(null) }
    var startsSlideshow by rememberSaveable { mutableStateOf(false) }
    val place = rememberPhotoPlace()
    val places = remember(state.photos, albums.data) {
        state.photos.associate { found ->
            found.photo.id to (albums.data?.find { it.id == found.albumId } ?: Album(found.albumId, found.albumTitle, null))
        }
    }
    val periods = remember(state.photos, places) {
        byPeriod(state.photos.map { it.photo }) { photo -> places.getValue(photo.id).details?.let { photoDate(photo, it) }?.value }
    }
    val shown = remember(periods) { periods.flatMap { it.items } }
    val index = shown.indexOfFirst { it.id == viewedId }
    if (index >= 0) {
        PhotoAcrossAlbums(
            gallery, state.photos, shown, index, places, startsSlideshow,
            onShow = { photo ->
                viewedId = photo.id
                opened.follow(shown.indexOfFirst { it.id == photo.id })
            },
            onClose = {
                place.showPhoto(shown[index].id)
                viewedId = null
            },
            onAlbum,
            onMarked = { photo, isFavorite -> opened.showFavorite(photo.id, isFavorite) },
        )
        return
    }
    val hasNotFound = photos.isEmpty() && reading.problem != null
    val isSettled = shown.isNotEmpty() || state.problem != null || hasNotFound || (photos.isNotEmpty() && !state.hasMore)
    var isRestored by remember { mutableStateOf(false) }
    LaunchedEffect(isSettled) { if (isSettled) isRestored = true }
    GalleryPage(
        onRefresh = overview.reader::refresh,
        state = place.grid,
        isLoaded = isRestored || isSettled,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.back_to_page, back), onBack)
            PageTitle(title, Modifier.padding(top = 8.dp, bottom = 8.dp))
            if (photos.isNotEmpty()) MutedText(facts)
            if (shown.size > 1) {
                LinkButton(stringResource(R.string.slideshow), onClick = {
                    startsSlideshow = true
                    viewedId = shown.first().id
                })
            }
            val problem = state.problem
            when {
                shown.isNotEmpty() -> { }
                problem != null -> OpenedProblem(problem, opened::load, header.onSignOut)
                hasNotFound -> OverviewProgress(reading, { overview.reader.refresh() }, header.onSignOut)
                !isSettled -> EmptyBox(stringResource(R.string.opened_loading))
                else -> EmptyBox(stringResource(R.string.opened_gone))
            }
        },
    ) { width ->
        val views = gallery.views
        val size = views.photoSize * if (width < 600.dp) 0.6f else 1f
        val lines = remember(periods, width, size, views.squarePhotos) {
            photoLines(periods, width.value, size, views.squarePhotos, PHOTO_GAP.value)
        }
        place.Follow(lines)
        val content: LazyGridScope.() -> Unit = {
            photos(
                lines, { places.getValue(it.id) }, gallery.images, albums.attempt, views, Selection(null, null),
                onOpen = {
                    startsSlideshow = false
                    viewedId = it.id
                },
            )
            if (lines.isNotEmpty()) {
                item(key = "more") {
                    Column(Modifier.fillMaxWidth().padding(top = 20.dp)) {
                        val problem = state.problem
                        when {
                            problem != null -> OpenedProblem(problem, opened::load, header.onSignOut)
                            state.isRunning -> MutedText(stringResource(R.string.opened_loading), Modifier.announced())
                            state.hasMore -> ActionButton(stringResource(R.string.opened_more), opened::more)
                        }
                    }
                }
            }
        }
        content
    }
}

@Composable
private fun OpenedProblem(problem: Problem, onRetry: () -> Unit, onSignOut: () -> Unit) {
    MutedText(stringResource(R.string.opened_problem), Modifier.padding(top = 8.dp))
    ProblemMessage(problem, onRetry, onSignOut)
}
