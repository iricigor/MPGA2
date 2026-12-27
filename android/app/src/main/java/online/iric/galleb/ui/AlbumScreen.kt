package online.iric.galleb.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.rememberLazyGridState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import coil3.ImageLoader
import online.iric.galleb.R
import online.iric.galleb.gallery.Photo
import online.iric.galleb.gallery.PhotoImage
import online.iric.galleb.gallery.PhotoVariant
import online.iric.galleb.gallery.Problem
import online.iric.galleb.ui.theme.palette

/** The photos of an album, or the photo that the user is looking at. */
@Composable
fun AlbumScreen(album: AlbumViewModel, gallery: GalleryViewModel, header: Header, menu: MenuState, onBack: () -> Unit) {
    val load by album.page.state.collectAsStateWithLifecycle()
    val albumId = load.data?.album?.id
    DisposableEffect(album, gallery, albumId) {
        val id = albumId
        if (id != null) gallery.observeAlbum(id) { album.page.reload().join() }
        onDispose { if (id != null) gallery.observeAlbum(id, null) }
    }
    LifecycleStartEffect(album) {
        album.page.refresh()
        onStopOrDispose { }
    }
    // Without any album left the whole gallery is closed, which only the list of albums finds out.
    val hasNoAccess = load.problem == Problem.NoAccess
    LaunchedEffect(hasNoAccess) { if (hasNoAccess) gallery.albums.refresh() }

    val grid = rememberLazyGridState()
    var viewedId by rememberSaveable { mutableStateOf<String?>(null) }
    val page = load.data
    val photos = page?.photos.orEmpty()
    val index = photos.indexOfFirst { it.id == viewedId }
    if (page == null || index < 0) {
        PhotoGrid(album, gallery, load, grid, gallery.images, header, onOpen = { viewedId = it.id }, onBack)
    } else {
        PhotoViewer(
            album = page.album,
            photos = photos,
            index = index,
            images = gallery.images,
            details = album::details,
            onShow = { viewedId = it.id },
            onClose = {
                grid.show(item = index + 1)
                viewedId = null
            },
            tools = {
                val current = photos.find { it.id == viewedId }
                if (current != null) PhotoActions(album, gallery, page.album, current, onDeleted = { viewedId = null })
            },
        )
    }
}

/** Scrolls to an item, unless it was on the screen when the grid was last shown. */
private fun LazyGridState.show(item: Int) {
    if (layoutInfo.visibleItemsInfo.none { it.index == item }) requestScrollToItem(item)
}

@Composable
private fun PhotoGrid(
    album: AlbumViewModel,
    gallery: GalleryViewModel,
    load: Load<AlbumPage>,
    state: LazyGridState,
    images: ImageLoader,
    header: Header,
    onOpen: (Photo) -> Unit,
    onBack: () -> Unit,
) {
    val page = load.data
    val photos = page?.photos
    GalleryPage(
        onRefresh = album.page::refresh,
        columns = GridCells.Adaptive(100.dp),
        columnGap = 12.dp,
        state = state,
        isLoaded = photos != null,
        bar = { PageBar(header) },
        top = {
            DemoNotice(header)
            LinkButton(stringResource(R.string.all_albums), onBack)
            if (page != null) Description(page)
            if (page != null) AlbumActions(album, gallery, page.album, onBack)
            UploadHistory(gallery)
            load.problem?.let { ProblemMessage(it, onRetry = { album.page.refresh() }, header.onSignOut) }
            when {
                page != null && page.album.details == null -> EmptyBox(stringResource(R.string.album_private))
                photos == null -> if (load.problem == null) EmptyBox(stringResource(R.string.loading_gallery))
                photos.isEmpty() -> EmptyBox(stringResource(R.string.album_empty))
            }
        },
    ) {
        if (page == null) return@GalleryPage
        items(photos.orEmpty(), key = { it.id }) { photo ->
            Box(
                Modifier
                    .padding(bottom = 12.dp)
                    .aspectRatio(1f)
                    .clip(RoundedCornerShape(10.dp))
                    .background(palette.subtle)
                    .clickable(role = Role.Button) { onOpen(photo) },
            ) {
                CroppedPhoto(PhotoImage(page.album.id, photo.id, PhotoVariant.Thumbnail), photo.name, images, load.attempt)
            }
        }
    }
}

@Composable
private fun Description(page: AlbumPage) {
    PageTitle(page.album.title)
    val details = page.album.details ?: return
    val facts = joinFacts(
        details.date?.toString(),
        details.location,
        photoCount(details.photoCount),
        details.role.label(),
    )
    MutedText(facts, Modifier.padding(bottom = 16.dp))
    if (details.description.isNotBlank()) Text(details.description, Modifier.padding(bottom = 20.dp))
}
