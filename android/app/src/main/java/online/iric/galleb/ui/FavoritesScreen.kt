package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.LazyGridScope
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import online.iric.galleb.R
import online.iric.galleb.gallery.Album
import online.iric.galleb.gallery.Favorite
import online.iric.galleb.gallery.GalleryLink
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.Problem
import online.iric.galleb.gallery.byPeriod
import online.iric.galleb.gallery.photoDate
import online.iric.galleb.ui.theme.DarkSurroundings
import online.iric.galleb.ui.theme.palette

/** The photos that the user marked in all albums, the oldest first. */
@Composable
fun FavoritesScreen(
    gallery: GalleryViewModel,
    header: Header,
    onAlbum: (albumId: String, photoId: String) -> Unit,
    onBack: () -> Unit,
) {
    val load by gallery.favorites.list.state.collectAsStateWithLifecycle()
    val albums by gallery.albums.state.collectAsStateWithLifecycle()
    LifecycleStartEffect(gallery) {
        gallery.favorites.list.refresh()
        // The albums tell the dates of photos that have none.
        if (gallery.albums.state.value.data == null) gallery.albums.refresh()
        onStopOrDispose { }
    }
    // Without any album left the whole gallery is closed, which only the list of albums finds out.
    val hasNoAccess = load.problem == Problem.NoAccess
    LaunchedEffect(hasNoAccess) { if (hasNoAccess) gallery.albums.refresh() }
    var viewedId by rememberSaveable { mutableStateOf<String?>(null) }
    var startsSlideshow by rememberSaveable { mutableStateOf(false) }
    val place = rememberPhotoPlace()
    fun open(photo: Photo, asSlideshow: Boolean) {
        gallery.favorites.dropRemoved()
        startsSlideshow = asSlideshow
        viewedId = photo.id
    }
    // A photo that loses its star stays until the viewer closes, so that the star can be set again.
    val favorites = remember(load.data, viewedId == null) {
        load.data.orEmpty().filter { viewedId != null || it.photo.isFavorite == true }
    }
    val places = remember(favorites, albums.data) {
        favorites.associate { favorite ->
            val known = albums.data?.find { it.id == favorite.albumId }
            favorite.photo.id to (known ?: Album(favorite.albumId, favorite.albumTitle, null))
        }
    }
    val periods = remember(favorites, places) {
        byPeriod(favorites.map { it.photo }) { photo -> places.getValue(photo.id).details?.let { photoDate(photo, it) }?.value }
    }
    val photos = remember(periods) { periods.flatMap { it.items } }
    val index = photos.indexOfFirst { it.id == viewedId }
    if (index >= 0) {
        PhotoAcrossAlbums(
            gallery, favorites, photos, index, places, startsSlideshow,
            onShow = { viewedId = it.id },
            onClose = {
                place.showPhoto(photos[index].id)
                viewedId = null
            },
            onAlbum,
        )
        return
    }
    GalleryPage(
        onRefresh = { gallery.favorites.list.refresh() },
        state = place.grid,
        isLoaded = load.data != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.all_albums), onBack)
            PageTitle(stringResource(R.string.favorites), Modifier.padding(top = 8.dp, bottom = 8.dp))
            val total = favorites.distinctBy { it.albumId }.size
            MutedText(
                joinFacts(
                    if (photos.isEmpty()) "" else pluralStringResource(R.plurals.favorites_from, total, photoCount(photos.size), total),
                    stringResource(R.string.favorites_private),
                ),
            )
            if (photos.size > 1) {
                LinkButton(
                    stringResource(R.string.slideshow),
                    onClick = { open(photos.first(), asSlideshow = true) },
                )
            }
            load.problem?.let { ProblemMessage(it, onRetry = { gallery.favorites.list.refresh() }, header.onSignOut) }
            when {
                photos.isNotEmpty() || load.problem != null -> Unit
                load.data == null -> EmptyBox(stringResource(R.string.loading_gallery))
                else -> EmptyState(stringResource(R.string.favorites_empty))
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
                lines, { places.getValue(it.id) }, gallery.images, load.attempt, views, Selection(null, null),
                onOpen = { open(it, asSlideshow = false) },
            )
        }
        content
    }
}

/** The star on a photo of the grid. */
@Composable
fun FavoriteBadge() {
    Box(Modifier.padding(4.dp).background(Color.Black.copy(alpha = 0.65f), CircleShape).padding(5.dp)) {
        CompositionLocalProvider(LocalContentColor provides Color.White) {
            AppSymbol(R.drawable.star_filled, stringResource(R.string.is_favorite), 14.dp)
        }
    }
}

/** Tells in the photo viewer that the star did not change. */
@Composable
fun FavoriteProblem(problem: Problem?) {
    if (problem == null) return
    MessageBox(
        stringResource(R.string.favorites_problem, problem.text()),
        palette.error,
        Modifier.padding(start = 12.dp, end = 12.dp, bottom = 8.dp).announced(),
    )
}

/**
 * A photo among those of several albums.
 *
 * @param onMarked is called when the star has changed.
 * @param collectionName what the photos have in common, or null when there is nothing to tell.
 * @param current what is known about a photo by now, if its details come later.
 * @param nearby asks for these details.
 * @param isSubstitute whether the photo took the place of one that is gone.
 */
@Composable
internal fun PhotoAcrossAlbums(
    gallery: GalleryViewModel,
    favorites: List<Favorite>,
    photos: List<Photo>,
    index: Int,
    places: Map<String, Album>,
    startsSlideshow: Boolean,
    onShow: (Photo) -> Unit,
    onClose: () -> Unit,
    onAlbum: (albumId: String, photoId: String) -> Unit,
    onMarked: (Photo, Boolean) -> Unit = { _, _ -> },
    collectionName: String? = null,
    current: (Photo) -> Photo = { it },
    nearby: NearbyDetails? = null,
    isSubstitute: Boolean = false,
) {
    val photo = current(photos[index])
    val album = places.getValue(photo.id)
    val state by gallery.favorites.state.collectAsStateWithLifecycle()
    LaunchedEffect(gallery) { gallery.favorites.forgetProblem() }
    DarkSurroundings {
        PhotoViewer(
            { places.getValue(it.id) },
            photos, index,
            images = gallery.images,
            views = gallery.views,
            details = { photoId -> gallery.favorites.details(favorites.first { it.photo.id == photoId }) },
            onShow, onClose,
            onDescribe = null,
            onEditDate = null,
            favorite = state.isFavorite(photo)?.let {
                FavoriteMark(it) { chosen -> gallery.favorites.mark(album.id, photo, chosen) { onMarked(photo, chosen) } }
            } ?: FavoriteMark(isOn = false, onChange = null).takeIf { state.isAvailable && !photo.hasDetails },
            privacy = if (gallery.isDemo) null else stringResource(R.string.photo_privacy),
            startsSlideshow = startsSlideshow,
            collectionName = collectionName,
            message = {
                FavoriteProblem(state.problem)
                if (isSubstitute) GoneNotice()
            },
            edited = { shown -> EditSection(gallery, places.getValue(shown.id), shown, onRevert = null) },
            current = current,
            nearby = nearby,
        ) { close ->
            MenuAction(stringResource(R.string.show_in_album)) {
                close()
                onAlbum(album.id, photo.id)
            }
            LinkMenuActions(GalleryLink(album.id, photo.id), close)
        }
    }
}
